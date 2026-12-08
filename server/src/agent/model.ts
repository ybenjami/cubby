import { openai } from '@ai-sdk/openai';
import { MockLanguageModelV1 } from 'ai/test';
import type { LanguageModelV1 } from 'ai';

// Extracts file ids from a propose prompt like the one built by
// server/src/agent/propose.ts:
//
//   Files to organize (N total):
//   - f1 "a.txt"
//   - f2 "sub/b.pdf" peek: "..."
//   ...
//
function extractFileIdsFromPrompt(prompt: string): string[] {
  const lines = prompt.split('\n');
  const ids: string[] = [];
  let inFiles = false;
  for (const line of lines) {
    if (line.startsWith('Files to organize')) {
      inFiles = true;
      continue;
    }
    if (!inFiles) continue;
    const match = /^- (f\d+) /.exec(line);
    if (match) ids.push(match[1]!);
  }
  return ids;
}

// Deterministic, offline stand-in for the real provider. Groups every
// visible file id into a single category called "Files". Good enough for
// every Phase 7 scenario (happy path, repeat run, rename, sensitive,
// cancel). CUBBY_MODEL=fixture also skips the OPENAI_API_KEY check so the
// whole app can run with no network.
function makeFixtureModel(): LanguageModelV1 {
  return new MockLanguageModelV1({
    defaultObjectGenerationMode: 'json',
    doGenerate: async ({ prompt }) => {
      let text = '';
      for (const message of prompt) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content as { type?: string; text?: string }[]) {
          if (part.type === 'text' && typeof part.text === 'string') text += part.text;
        }
      }
      const ids = extractFileIdsFromPrompt(text);
      const plan = {
        categories: [{ name: 'Files', files: ids.length > 0 ? ids : ['f0'] }],
      };
      return {
        text: JSON.stringify(plan),
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 20 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      };
    },
  });
}

export function getProductionModel(): LanguageModelV1 {
  if (process.env.CUBBY_MODEL === 'fixture') return makeFixtureModel();
  const modelId = process.env.MODEL_ID ?? 'gpt-4o-mini';
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not set');
  }
  return openai(modelId);
}
