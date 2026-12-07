import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { buildAgentTools } from '../src/agent/tools.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-agent-tools-'));
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

interface ExecutableTool {
  execute: (args: unknown, context: unknown) => Promise<unknown>;
}

async function runTool(tool: unknown, args: unknown): Promise<unknown> {
  return (tool as ExecutableTool).execute(args, {} as unknown);
}

describe('buildAgentTools', () => {
  it('lists directory contents at the root with "."', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a', 'utf8');
    await writeFile(join(tmp, 'b.txt'), 'b', 'utf8');
    const tools = buildAgentTools(root);
    const entries = (await runTool(tools.list_directory, { path: '.' })) as {
      name: string;
    }[];
    const names = entries.map((entry) => entry.name).sort();
    expect(names).toEqual(['a.txt', 'b.txt']);
  });

  it('creates and removes an empty subdirectory', async () => {
    const tools = buildAgentTools(root);
    await runTool(tools.create_subdirectory, { path: 'Receipts' });
    expect(await readdir(tmp)).toContain('Receipts');
    await runTool(tools.remove_empty_subdirectory, { path: 'Receipts' });
    expect(await readdir(tmp)).not.toContain('Receipts');
  });

  it('reads a small file and refuses one whose name looks sensitive', async () => {
    await writeFile(join(tmp, 'note.txt'), 'hello', 'utf8');
    await writeFile(join(tmp, '.env'), 'OPENAI_API_KEY=secret', 'utf8');
    const tools = buildAgentTools(root);
    const read = (await runTool(tools.read_file, { path: 'note.txt' })) as { text: string };
    expect(read.text).toBe('hello');
    await expect(runTool(tools.read_file, { path: '.env' })).rejects.toThrow(/sensitive/);
  });

  it('moves a regular file to a new path', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a', 'utf8');
    const tools = buildAgentTools(root);
    await runTool(tools.create_subdirectory, { path: 'Files' });
    await runTool(tools.move_file, { from: 'a.txt', to: 'Files/a.txt' });
    expect(await readdir(join(tmp, 'Files'))).toEqual(['a.txt']);
  });

  it('calls the onCall announcer for each execution', async () => {
    const calls: { name: string; args: unknown }[] = [];
    const tools = buildAgentTools(root, {
      onCall: (name, args) => {
        calls.push({ name, args });
      },
    });
    await runTool(tools.create_subdirectory, { path: 'Files' });
    expect(calls).toEqual([{ name: 'create_subdirectory', args: { path: 'Files' } }]);
  });
});
