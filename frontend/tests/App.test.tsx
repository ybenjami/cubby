import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { App } from '../src/App';
import type { ProposedPlan } from '../src/types';
import { inventory, json, routedFetch, sessionRoute } from './fixtures';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const samplePlan: ProposedPlan = {
  inventory: inventory(),
  categories: [{ name: 'Files', fileCount: 2, sampleFiles: ['a.txt', 'b.txt'] }],
  sensitiveFiles: [],
};

describe('App', () => {
  it('renders the rest view with the default folder hint', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: /Pick a folder/ })).toBeInTheDocument();
    expect(screen.getByLabelText('folder path')).toHaveValue('/Users/you/Downloads');
  });

  it('⌘↵ from the rest view fires an organize request', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/propose': () => json(samplePlan) }),
    ) as unknown as typeof fetch;
    render(<App />);
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    await screen.findByRole('heading', { name: "Here's your plan." });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/propose',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
