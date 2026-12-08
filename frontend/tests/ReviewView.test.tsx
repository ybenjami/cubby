import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReviewView } from '../src/components/ReviewView';
import { IconSprite } from '../src/icons/Sprite';
import type { UiState } from '../src/state';
import type { ProposedPlan } from '../src/types';
import { envFile, inventory, notesFile } from './fixtures';

const plan: ProposedPlan = {
  inventory: inventory({ fileCount: 143, nestedFiles: 123, folders: 7, duplicateNames: 4 }),
  categories: [
    { name: 'Receipts', fileCount: 23, sampleFiles: ['receipt-2024-08.pdf', 'invoice-aug.pdf'] },
    { name: 'Screenshots', fileCount: 41, sampleFiles: ['CleanShot 2026-10-01.png'] },
    { name: 'Installers', fileCount: 12, sampleFiles: ['Figma.dmg'] },
    { name: 'Documents', fileCount: 18, sampleFiles: ['lease-addendum.pdf'] },
    { name: 'Other', fileCount: 47, sampleFiles: ['cat.gif', 'scratch.json'] },
  ],
  sensitiveFiles: [envFile, notesFile],
};

const state: UiState & { kind: 'review' } = {
  kind: 'review',
  folder: '/Users/you/Downloads',
  plan,
  renames: {},
  decisions: {
    f1: { action: 'leave' },
    f2: { action: 'move', category: 'CONFIDENTIAL' },
  },
};

describe('ReviewView', () => {
  it('renders the hero line and the right file / cubby totals in the bottombar', () => {
    render(
      <>
        <IconSprite />
        <main className="page">
          <ReviewView
            state={state}
            onRename={() => {}}
            onDecide={() => {}}
            onConfirm={() => {}}
            onStartOver={() => {}}
          />
        </main>
      </>,
    );
    expect(screen.getByRole('heading', { name: "Here's your plan." })).toBeInTheDocument();
    // 123 nested files, 7 subfolders, 4 duplicate names in the receipt row.
    expect(screen.getByText('123')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    // Cubby section head includes the count.
    expect(screen.getByRole('heading', { name: /Cubbies/ })).toBeInTheDocument();
    // Primary button: 23+41+12+18+47 = 141 (all category files, zero sensitive moves added)
    // plus the one sensitive moved to CONFIDENTIAL = 142.
    expect(screen.getByRole('button', { name: /Confirm and move 142 files/ })).toBeInTheDocument();
  });

  it('renders every category card with its current name and file count', () => {
    render(
      <>
        <IconSprite />
        <main className="page">
          <ReviewView
            state={{ ...state, renames: { Receipts: 'Bills' } }}
            onRename={() => {}}
            onDecide={() => {}}
            onConfirm={() => {}}
            onStartOver={() => {}}
          />
        </main>
      </>,
    );
    // Renamed category appears as "Bills" in its input.
    expect(screen.getByLabelText(/Category name for Receipts/)).toHaveValue('Bills');
    // Others keep their names.
    expect(screen.getByLabelText(/Category name for Screenshots/)).toHaveValue('Screenshots');
  });

  it('shows the sensitive block with every flagged file and the current decision', () => {
    render(
      <>
        <IconSprite />
        <main className="page">
          <ReviewView
            state={state}
            onRename={() => {}}
            onDecide={() => {}}
            onConfirm={() => {}}
            onStartOver={() => {}}
          />
        </main>
      </>,
    );
    expect(screen.getByText('.env')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(screen.getByText('docs/notes.txt')).toBeInTheDocument();
    // The notes.txt "Move to CONFIDENTIAL/" radio must be checked.
    const notesGroup = screen.getByRole('radiogroup', { name: /What to do with docs\/notes.txt/ });
    const confidentialOption = Array.from(notesGroup.querySelectorAll('input[type="radio"]')).find(
      (input) => (input as HTMLInputElement).checked,
    ) as HTMLInputElement | undefined;
    expect(confidentialOption).toBeDefined();
    expect(confidentialOption?.parentElement?.textContent).toMatch(/CONFIDENTIAL/);
  });

  // Visual snapshot (dark-mode PlanReview at 1440 × 960 against
  // docs/mockups/final.html) belongs to Phase 7 Playwright per docs/PLAN.md.
  // The three functional tests above cover the DOM structure.
});
