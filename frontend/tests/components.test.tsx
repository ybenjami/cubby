import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BottomBar } from '../src/components/BottomBar';
import { CategoryCard } from '../src/components/CategoryCard';
import { DoneView } from '../src/components/DoneView';
import { ExecutingView } from '../src/components/ExecutingView';
import { Header } from '../src/components/Header';
import { HeroCard } from '../src/components/HeroCard';
import { LiveLog } from '../src/components/LiveLog';
import { RestView } from '../src/components/RestView';
import { SensitiveCard } from '../src/components/SensitiveCard';
import { IconSprite, categoryGlyphId } from '../src/icons/Sprite';
import type { UiState } from '../src/state';
import type { ExecuteEvent, ProposedCategory, SensitiveAction } from '../src/types';
import { envFile, inventory, notesFile, runFinished, toolFinished } from './fixtures';

describe('Header', () => {
  it('shows the wordmark and tagline', () => {
    render(<Header />);
    expect(screen.getByText('Cubby')).toBeInTheDocument();
    expect(screen.getByText(/Organize a folder/)).toBeInTheDocument();
  });
});

describe('IconSprite', () => {
  it('renders the inline SVG sprite once', () => {
    const { container } = render(<IconSprite />);
    expect(container.querySelector('#i-folder')).not.toBeNull();
    expect(container.querySelector('#i-cubbies')).not.toBeNull();
  });
});

describe('categoryGlyphId', () => {
  it('matches domain words to their category glyph', () => {
    expect(categoryGlyphId('Receipts')).toBe('i-receipt');
    expect(categoryGlyphId('Screenshots')).toBe('i-image');
    expect(categoryGlyphId('Installers')).toBe('i-package');
    expect(categoryGlyphId('Documents')).toBe('i-file');
  });

  it('falls back to the nine-dot grid for anything else', () => {
    expect(categoryGlyphId('Misc')).toBe('i-dots');
  });
});

describe('BottomBar', () => {
  it('renders the summary and default confirm label', () => {
    const onStartOver = vi.fn();
    const onConfirm = vi.fn();
    render(
      <BottomBar fileCount={42} cubbyCount={5} onStartOver={onStartOver} onConfirm={onConfirm} />,
    );
    expect(screen.getByText(/Ready to move/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm and move 42 files/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start over/ }));
    expect(onStartOver).toHaveBeenCalledTimes(1);
  });

  it('respects a custom confirm label and disabled flag', () => {
    render(
      <BottomBar
        fileCount={1}
        cubbyCount={1}
        onStartOver={() => {}}
        onConfirm={() => {}}
        disabled
        confirmLabel="Go"
      />,
    );
    const button = screen.getByRole('button', { name: 'Go' });
    expect(button).toBeDisabled();
  });
});

describe('HeroCard', () => {
  it('shows the folder chip and what was found, without claiming anything moved', () => {
    render(
      <HeroCard
        folder="/Users/you/Downloads"
        inventory={inventory({ fileCount: 143, nestedFiles: 123, folders: 7, duplicateNames: 4 })}
      />,
    );
    expect(screen.getByText('/Users/you/Downloads')).toBeInTheDocument();
    expect(screen.getByText(/· 143 files/)).toBeInTheDocument();
    expect(screen.getByText('123')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText(/Nothing has moved yet/)).toBeInTheDocument();
    expect(screen.queryByText(/flattened|removed|resolved/)).toBeNull();
  });
});

describe('CategoryCard', () => {
  const category: ProposedCategory = {
    name: 'Receipts',
    fileCount: 12,
    sampleFiles: ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf', 'f.pdf'],
  };

  it('renders the file count and up to five sample files', () => {
    render(<CategoryCard category={category} currentName="Receipts" onRename={() => {}} />);
    expect(screen.getByText('12 files')).toBeInTheDocument();
    for (const file of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf']) {
      expect(screen.getByText(file)).toBeInTheDocument();
    }
    expect(screen.queryByText('f.pdf')).toBeNull();
  });

  it('calls onRename when the name input changes', () => {
    const onRename = vi.fn();
    render(<CategoryCard category={category} currentName="Receipts" onRename={onRename} />);
    fireEvent.change(screen.getByLabelText(/Category name for Receipts/), {
      target: { value: 'Bills' },
    });
    expect(onRename).toHaveBeenCalledWith('Bills');
  });

  it('applies the full-width class when flagged', () => {
    const { container } = render(
      <CategoryCard category={category} currentName="Receipts" onRename={() => {}} fullWidth />,
    );
    expect(container.querySelector('.cat.full-width')).not.toBeNull();
  });
});

describe('SensitiveCard', () => {
  const file = notesFile;

  it('renders the file and tags content matches', () => {
    render(
      <SensitiveCard
        file={file}
        categoryOptions={['Receipts', 'CONFIDENTIAL']}
        decision={{ action: 'leave' }}
        onDecide={() => {}}
      />,
    );
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(screen.getByText('docs/notes.txt')).toBeInTheDocument();
    expect(screen.getByText('content match')).toBeInTheDocument();
  });

  it('tags a name-match reason as "name match"', () => {
    const { container } = render(
      <SensitiveCard
        file={envFile}
        categoryOptions={['CONFIDENTIAL']}
        decision={{ action: 'leave' }}
        onDecide={() => {}}
      />,
    );
    expect(container.querySelector('.tag')?.textContent).toBe('name match');
  });

  it('calls onDecide when a radio is picked', async () => {
    const onDecide = vi.fn<(d: SensitiveAction) => void>();

    function Host() {
      const [decision, setDecision] = useState<SensitiveAction>({ action: 'leave' });
      return (
        <SensitiveCard
          file={file}
          categoryOptions={['Receipts', 'CONFIDENTIAL']}
          decision={decision}
          onDecide={(d) => {
            setDecision(d);
            onDecide(d);
          }}
        />
      );
    }

    render(<Host />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/Move to CONFIDENTIAL\//));
    expect(onDecide).toHaveBeenLastCalledWith({ action: 'move', category: 'CONFIDENTIAL' });
    await user.click(screen.getByLabelText(/Leave in place/));
    expect(onDecide).toHaveBeenLastCalledWith({ action: 'leave' });
  });
});

describe('RestView', () => {
  it('disables Organize until the folder is non-empty', () => {
    render(<RestView folder="  " onFolderChange={() => {}} onOrganize={() => {}} />);
    expect(screen.getByRole('button', { name: 'Organize' })).toBeDisabled();
  });

  it('calls onOrganize when clicked and surfaces error after blur', async () => {
    const onOrganize = vi.fn();
    const onFolderChange = vi.fn();
    render(
      <RestView
        folder="/a"
        onFolderChange={onFolderChange}
        onOrganize={onOrganize}
        error="That folder does not exist."
      />,
    );
    const user = userEvent.setup();
    const input = screen.getByLabelText('folder path');
    await user.click(input);
    input.dispatchEvent(new FocusEvent('blur'));
    await user.click(screen.getByRole('button', { name: 'Organize' }));
    expect(onOrganize).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('That folder does not exist.');
  });

  it('propagates folder text changes', () => {
    const onFolderChange = vi.fn();
    render(<RestView folder="/a" onFolderChange={onFolderChange} onOrganize={() => {}} />);
    fireEvent.change(screen.getByLabelText('folder path'), { target: { value: '/b' } });
    expect(onFolderChange).toHaveBeenCalledWith('/b');
  });
});

describe('ExecutingView', () => {
  const baseState: UiState & { kind: 'executing' } = {
    kind: 'executing',
    folder: '/a',
    plan: {
      inventory: inventory({ fileCount: 10 }),
      categories: [
        { name: 'Receipts', fileCount: 3, sampleFiles: [] },
        { name: 'Screenshots', fileCount: 4, sampleFiles: [] },
      ],
      sensitiveFiles: [],
    },
    renames: {},
    decisions: {},
    events: [],
    cancelling: false,
  };

  it('counts only fully completed moves against the total', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_finished',
        data: toolFinished('move-1'),
      },
      {
        type: 'tool_finished',
        data: toolFinished('move-2', { ok: false, status: 'partial', error: 'both exist' }),
      },
      {
        type: 'tool_finished',
        data: toolFinished('create-1'),
      },
    ];
    render(<ExecutingView state={{ ...baseState, events }} onCancel={() => {}} />);
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
  });

  it('switches wording when cancelling and disables the cancel button', () => {
    render(<ExecutingView state={{ ...baseState, cancelling: true }} onCancel={() => {}} />);
    expect(screen.getByRole('heading', { name: /Stopping/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('calls onCancel when the cancel button is clicked', () => {
    const onCancel = vi.fn();
    render(<ExecutingView state={baseState} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('DoneView', () => {
  const baseState: UiState & { kind: 'done' } = {
    kind: 'done',
    folder: '/a',
    summary: runFinished({ moved: 7, folders: 2, sensitiveHandled: 1, durationMs: 1420 }),
    events: [],
  };

  function done(summary: Parameters<typeof runFinished>[0]): UiState & { kind: 'done' } {
    return { ...baseState, summary: runFinished(summary) };
  }

  it('shows the success headline and the sensitive count', () => {
    render(<DoneView state={baseState} onStartOver={() => {}} />);
    expect(
      screen.getByRole('heading', { name: /Moved 7 files into 2 folders in 1\.4 s/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 sensitive files moved per your call/)).toBeInTheDocument();
  });

  it('mentions files already in place and removed folders', () => {
    render(
      <DoneView
        state={done({ moved: 1, alreadyInPlace: 3, foldersRemoved: 2 })}
        onStartOver={() => {}}
      />,
    );
    expect(
      screen.getByText(/3 already in place\. 2 emptied subfolders removed\./),
    ).toBeInTheDocument();
  });

  it('shows the cancelled headline and where the record is kept', () => {
    const state = done({
      ok: false,
      status: 'cancelled',
      reason: 'cancelled',
      moved: 3,
      folders: 1,
      memorySaved: false,
      journal: '.cubby/journal/r.jsonl',
    });
    render(<DoneView state={state} onStartOver={() => {}} />);
    expect(screen.getByRole('heading', { name: /Cancelled\. 3 files moved/ })).toBeInTheDocument();
    expect(screen.getByText(/No sensitive files were moved/)).toBeInTheDocument();
    expect(screen.getByText('.cubby/journal/r.jsonl')).toBeInTheDocument();
  });

  it('shows the failure headline and the error', () => {
    const state = done({
      ok: false,
      status: 'failed',
      reason: 'tool-error',
      moved: 2,
      memorySaved: false,
      failure: { from: 'a', to: 'b', error: 'disk on fire' },
    });
    render(<DoneView state={state} onStartOver={() => {}} />);
    expect(
      screen.getByRole('heading', { name: /Something stopped the run after 2 files/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/disk on fire/)).toBeInTheDocument();
  });

  it('never presents a partial move as a success and lists the paths to check', () => {
    const state = done({
      ok: false,
      status: 'partial',
      reason: 'partial-move',
      moved: 4,
      memorySaved: false,
      journal: '.cubby/journal/r.jsonl',
      recovery: [{ from: 'b.txt', to: 'Files/b.txt', message: 'Both paths exist.' }],
    });
    render(<DoneView state={state} onStartOver={() => {}} />);
    expect(screen.getByRole('heading', { name: /only partly moved/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Moved/ })).toBeNull();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('b.txt');
    expect(alert).toHaveTextContent('and Files/b.txt');
    expect(alert).toHaveTextContent('Both paths exist.');
    expect(alert).toHaveTextContent('.cubby/journal/r.jsonl');
  });

  it('warns when categories could not be saved for next time', () => {
    const state = done({
      moved: 2,
      memorySaved: false,
      warning: 'Categories were not saved: EROFS',
    });
    render(<DoneView state={state} onStartOver={() => {}} />);
    expect(screen.getByRole('heading', { name: /^Moved 2 files/ })).toBeInTheDocument();
    expect(screen.getByText(/Categories were not saved: EROFS/)).toBeInTheDocument();
  });

  it('toggles the activity log and calls onStartOver', () => {
    const onStartOver = vi.fn();
    render(<DoneView state={baseState} onStartOver={onStartOver} />);
    fireEvent.click(screen.getByRole('button', { name: 'View activity' }));
    expect(screen.getByRole('button', { name: 'Hide activity' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Organize another folder' }));
    expect(onStartOver).toHaveBeenCalledTimes(1);
  });
});

describe('LiveLog', () => {
  it('folds a tool_started + tool_finished pair into one OK row', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'move-1', tool: 'move_file', arguments: { from: 'a.txt', to: 'X/a.txt' } },
      },
      { type: 'tool_finished', data: toolFinished('move-1', { durationMs: 12 }) },
    ];
    render(<LiveLog events={events} />);
    expect(screen.getByText('move_file')).toBeInTheDocument();
    expect(screen.getByText('a.txt → X/a.txt')).toBeInTheDocument();
    expect(screen.getByText('12 ms')).toBeInTheDocument();
  });

  it('summarizes create_subdirectory with its path and shows the running placeholder', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'Bills' } },
      },
    ];
    render(<LiveLog events={events} />);
    expect(screen.getByText('Bills')).toBeInTheDocument();
    expect(screen.getByText('…')).toBeInTheDocument();
  });

  it('marks failed finishes with the error class and shows why', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'move-2', tool: 'move_file', arguments: { from: 'x', to: 'y' } },
      },
      {
        type: 'tool_finished',
        data: toolFinished('move-2', { ok: false, status: 'failed', error: 'nope' }),
      },
    ];
    const { container } = render(<LiveLog events={events} />);
    expect(container.querySelector('.row.err')).not.toBeNull();
    expect(screen.getByText('nope')).toBeInTheDocument();
  });

  it('marks a partial move distinctly from success', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'move-3', tool: 'move_file', arguments: { from: 'x', to: 'y' } },
      },
      {
        type: 'tool_finished',
        data: toolFinished('move-3', { ok: false, status: 'partial', error: 'Both paths exist.' }),
      },
    ];
    const { container } = render(<LiveLog events={events} />);
    expect(container.querySelector('.row.partial[data-status="partial"]')).not.toBeNull();
    expect(screen.getByText('Both paths exist.')).toBeInTheDocument();
  });

  it('shows a kept (non-empty) folder as skipped, not failed', () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'remove-4', tool: 'remove_empty_subdirectory', arguments: { path: 'old' } },
      },
      {
        type: 'tool_finished',
        data: toolFinished('remove-4', { ok: false, status: 'skipped', error: 'ENOTEMPTY' }),
      },
    ];
    const { container } = render(<LiveLog events={events} />);
    expect(container.querySelector('.row.skip')).not.toBeNull();
    expect(container.querySelector('.row.err')).toBeNull();
  });
});
