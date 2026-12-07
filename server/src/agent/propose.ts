import { generateObject, type LanguageModelV1 } from 'ai';
import { z } from 'zod';
import { prepareRoot } from '../fs/scope.js';
import { executeFlatten, planFlatten } from '../fs/flatten.js';
import { removeEmptyDirectories } from '../fs/empty.js';
import { listDirectory } from '../fs/tools.js';
import { isSensitiveName } from '../sensitive/names.js';
import { looksLikeSecret } from '../sensitive/content.js';
import { peekFile } from '../sensitive/peek.js';
import { readMemory, type MemoryCategory } from './memory.js';
import { preflightPath } from './preflight.js';
import type { PlanCategory, SensitiveFile, StoredPlan } from '../plans/store.js';

const FILE_CAP = 500;
const PEEK_IN_PROMPT = 160;

export interface PreflightLog {
  readonly fileCount: number;
  readonly flattened: number;
  readonly emptyRemoved: number;
  readonly collisionsResolved: number;
}

export interface ProposedPlanResponse {
  readonly preflightLog: PreflightLog;
  readonly categories: readonly {
    readonly name: string;
    readonly fileCount: number;
    readonly sampleFiles: readonly string[];
  }[];
  readonly sensitiveFiles: readonly SensitiveFile[];
}

export type ProposeOutcome =
  | { readonly ok: true; readonly response: ProposedPlanResponse; readonly stored: StoredPlan }
  | {
      readonly ok: false;
      readonly reason: 'not-a-directory' | 'refused-system-path' | 'not-found' | 'too-many-files';
      readonly fileCount?: number;
    };

const PlanSchema = z.object({
  categories: z
    .array(
      z.object({
        name: z.string().min(1).max(60),
        files: z.array(z.string()).min(1),
      }),
    )
    .min(1)
    .max(15),
});

const SYSTEM_PROMPT = `
You help a user organize files in one folder. You receive a list of
filenames and a short peek at the readable text files, plus the
categories the user confirmed on a previous run (if any).

Propose 3–10 category names (short nouns like Receipts, Screenshots,
Installers, Documents, Other) and assign every listed file to exactly one
category.

Rules:
- Prefer the user's previous category names if they still fit the current
  files. Invent new categories only when needed.
- Every file in the list must appear in exactly one category.
- Do not invent filenames. Use only the names from the list.
- Group similar file types (all screenshots together, all installers
  together, and so on).
- Use "Other" as a last resort for files that do not fit anywhere else.
`.trim();

function buildPrompt(
  folder: string,
  files: readonly string[],
  peeks: ReadonlyMap<string, string>,
  previous: readonly MemoryCategory[] | null,
  sensitive: readonly SensitiveFile[],
): string {
  const lines: string[] = [];
  lines.push(`Folder: ${folder}`);
  lines.push('');
  if (previous && previous.length > 0) {
    lines.push('Previous categories from this folder:');
    for (const cat of previous) {
      const samples = cat.examples.slice(0, 3).join(', ');
      lines.push(`- ${cat.name}${samples ? ` (examples: ${samples})` : ''}`);
    }
    lines.push('');
  }
  lines.push(`Files to organize (${files.length} total):`);
  for (const file of files) {
    const peek = peeks.get(file);
    if (peek) {
      const single = peek.replace(/\s+/g, ' ').slice(0, PEEK_IN_PROMPT);
      lines.push(`- ${file} — peek: ${JSON.stringify(single)}`);
    } else {
      lines.push(`- ${file}`);
    }
  }
  if (sensitive.length > 0) {
    lines.push('');
    lines.push(
      'Sensitive files (do NOT assign to any category; the user handles these separately):',
    );
    for (const s of sensitive) lines.push(`- ${s.name}`);
  }
  return lines.join('\n');
}

function reconcile(
  proposed: readonly { readonly name: string; readonly files: readonly string[] }[],
  eligible: readonly string[],
): PlanCategory[] {
  const allowed = new Set(eligible);
  const assigned = new Set<string>();
  const result: PlanCategory[] = [];
  for (const cat of proposed) {
    const files: string[] = [];
    for (const file of cat.files) {
      if (allowed.has(file) && !assigned.has(file)) {
        files.push(file);
        assigned.add(file);
      }
    }
    if (files.length > 0) result.push({ name: cat.name, files });
  }
  const leftover = eligible.filter((file) => !assigned.has(file));
  if (leftover.length > 0) {
    const existingOther = result.findIndex((c) => c.name.toLowerCase() === 'other');
    if (existingOther >= 0) {
      const base = result[existingOther]!;
      result[existingOther] = { name: base.name, files: [...base.files, ...leftover] };
    } else {
      result.push({ name: 'Other', files: leftover });
    }
  }
  return result;
}

export async function propose(args: {
  folder: string;
  model: LanguageModelV1;
}): Promise<ProposeOutcome> {
  const check = await preflightPath(args.folder);
  if (!check.ok) return { ok: false, reason: check.reason };

  const root = await prepareRoot(check.resolved);

  const plan = await planFlatten(root);
  if (plan.totalFiles > FILE_CAP) {
    return { ok: false, reason: 'too-many-files', fileCount: plan.totalFiles };
  }

  await executeFlatten(root, plan);
  const empty = await removeEmptyDirectories(root);

  const entries = await listDirectory(root, '.');
  const rootFiles = entries
    .filter((entry) => !entry.isDirectory)
    .map((entry) => entry.name)
    .sort();

  const sensitiveByName = new Set<string>();
  const sensitiveByContent = new Map<string, string>();
  const peeks = new Map<string, string>();

  for (const file of rootFiles) {
    if (isSensitiveName(file)) {
      sensitiveByName.add(file);
      continue;
    }
    const peek = await peekFile(root, file);
    if ('text' in peek) {
      const secret = looksLikeSecret(peek.text);
      if (secret.hit) {
        sensitiveByContent.set(file, `contains ${secret.match}`);
      } else {
        peeks.set(file, peek.text);
      }
    }
  }

  const sensitiveFiles: SensitiveFile[] = [
    ...[...sensitiveByName].map((name) => ({ name, reason: 'name match' as const })),
    ...[...sensitiveByContent.entries()].map(([name, reason]) => ({ name, reason })),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const toCategorize = rootFiles.filter(
    (file) => !sensitiveByName.has(file) && !sensitiveByContent.has(file),
  );

  const previous = await readMemory(root);

  const preflightLog: PreflightLog = {
    fileCount: plan.totalFiles,
    flattened: plan.moves.length,
    emptyRemoved: empty.removed.length,
    collisionsResolved: plan.collisionsResolved,
  };

  let categoriesForPlan: PlanCategory[];

  if (toCategorize.length === 0) {
    categoriesForPlan = [];
  } else {
    const prompt = buildPrompt(root.absolute, toCategorize, peeks, previous, sensitiveFiles);
    const { object } = await generateObject({
      model: args.model,
      schema: PlanSchema,
      system: SYSTEM_PROMPT,
      prompt,
    });
    categoriesForPlan = reconcile(object.categories, toCategorize);
  }

  const stored: StoredPlan = {
    folder: root.absolute,
    categories: categoriesForPlan,
    sensitiveFiles,
  };

  const response: ProposedPlanResponse = {
    preflightLog,
    categories: categoriesForPlan.map((cat) => ({
      name: cat.name,
      fileCount: cat.files.length,
      sampleFiles: cat.files.slice(0, 5),
    })),
    sensitiveFiles,
  };

  return { ok: true, response, stored };
}
