import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getProductionModel } from '../src/agent/model.js';

let originalEnv: Record<string, string | undefined>;

beforeEach(() => {
  originalEnv = {
    CUBBY_MODEL: process.env.CUBBY_MODEL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    MODEL_ID: process.env.MODEL_ID,
  };
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('getProductionModel', () => {
  it('returns a deterministic fixture model when CUBBY_MODEL=fixture', async () => {
    process.env.CUBBY_MODEL = 'fixture';
    delete process.env.OPENAI_API_KEY;
    const model = getProductionModel();
    const result = await model.doGenerate({
      inputFormat: 'messages',
      mode: { type: 'object-json' },
      prompt: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Files to organize (2 total):\n- f1 "a.txt"\n- f2 "sub/b.pdf" peek: "..."\n',
            },
          ],
        },
      ],
    });
    expect(result.finishReason).toBe('stop');
    const parsed = JSON.parse(result.text ?? '{}') as {
      categories: { name: string; files: string[] }[];
    };
    expect(parsed.categories[0]?.name).toBe('Files');
    expect(parsed.categories[0]?.files).toEqual(['f1', 'f2']);
  });

  it('throws when neither CUBBY_MODEL=fixture nor OPENAI_API_KEY is set', () => {
    delete process.env.CUBBY_MODEL;
    delete process.env.OPENAI_API_KEY;
    expect(() => getProductionModel()).toThrow(/OPENAI_API_KEY/);
  });

  it('constructs an OpenAI model when the API key is set', () => {
    delete process.env.CUBBY_MODEL;
    process.env.OPENAI_API_KEY = 'test-key-not-used';
    process.env.MODEL_ID = 'gpt-4o-mini';
    const model = getProductionModel();
    expect(model).toBeDefined();
    expect(typeof model.doGenerate).toBe('function');
  });
});
