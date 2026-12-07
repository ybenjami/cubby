import { openai } from '@ai-sdk/openai';
import { MockLanguageModelV1 } from 'ai/test';
import type { LanguageModelV1 } from 'ai';

// Extracts filenames from a propose prompt like the one built by
// server/src/agent/propose.ts:
//
//   Files to organize (N total):
//   - a.txt
//   - b.pdf — peek: "..."
//   ...
//
function extractFilenamesFromPrompt(prompt: string): string[] {
  const lines = prompt.split('\n');
  const files: string[] = [];
  let inFiles = false;
  for (const line of lines) {
    if (line.startsWith('Files to organize')) {
      inFiles = true;
      continue;
    }
    if (line.startsWith('Sensitive files')) break;
    if (!inFiles) continue;
    if (!line.startsWith('- ')) continue;
    const rest = line.slice(2);
    const peekIdx = rest.indexOf(' — peek:');
    files.push((peekIdx < 0 ? rest : rest.slice(0, peekIdx)).trim());
  }
  return files;
}

// Deterministic, offline stand-in for the real provider. Groups every
// visible file into a single category called "Files". Good enough for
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
      const files = extractFilenamesFromPrompt(text);
      const plan = {
        categories: [
          {
            name: 'Files',
            files: files.length > 0 ? files : ['placeholder.txt'],
          },
        ],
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
