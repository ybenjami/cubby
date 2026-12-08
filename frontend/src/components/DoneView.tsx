import { useState } from 'react';
import { LiveLog } from './LiveLog';
import type { UiState } from '../state';
import type { RunFinished } from '../types';

interface Props {
  state: UiState & { kind: 'done' };
  onStartOver: () => void;
}

function headline(summary: RunFinished): string {
  const seconds = (summary.durationMs / 1000).toFixed(1);
  switch (summary.status) {
    case 'completed':
      return `Moved ${summary.moved} files into ${summary.folders} folders in ${seconds} s.`;
    case 'cancelled':
      return `Cancelled. ${summary.moved} files moved into ${summary.folders} folders.`;
    case 'partial':
      return `Stopped after ${summary.moved} files: one file was only partly moved.`;
    default:
      return `Something stopped the run after ${summary.moved} files.`;
  }
}

function details(summary: RunFinished): string[] {
  const lines: string[] = [];
  if (summary.alreadyInPlace > 0) lines.push(`${summary.alreadyInPlace} already in place.`);
  if (summary.foldersRemoved > 0)
    lines.push(`${summary.foldersRemoved} emptied subfolders removed.`);
  lines.push(
    summary.sensitiveHandled > 0
      ? `${summary.sensitiveHandled} sensitive files moved per your call.`
      : 'No sensitive files were moved.',
  );
  if (summary.status !== 'completed') lines.push('Files already moved stay moved.');
  if (summary.failure && summary.status === 'failed') lines.push(summary.failure.error);
  if (summary.warning) lines.push(summary.warning);
  return lines;
}

function Recovery({ summary }: { summary: RunFinished }) {
  if (!summary.recovery || summary.recovery.length === 0) return null;
  return (
    <div className="sens-wrap" role="alert">
      <h3>Check these files before doing anything else</h3>
      <p className="lead">
        Cubby stopped so nothing else could go wrong. No file was overwritten or deleted.
        {summary.journal && (
          <>
            {' '}
            The full record is in <code>{summary.journal}</code> inside the folder; delete it once
            you've sorted these out to organize this folder again.
          </>
        )}
      </p>
      {summary.recovery.map((item) => (
        <div className="sens-card" key={`${item.from ?? ''}→${item.to ?? item.path ?? ''}`}>
          <div className="top">
            <div className="name">{item.from ?? item.path}</div>
          </div>
          {item.to && <div className="path">and {item.to}</div>}
          <div className="reason">{item.message}</div>
        </div>
      ))}
    </div>
  );
}

export function DoneView({ state, onStartOver }: Props) {
  const [showLog, setShowLog] = useState(false);
  const { summary } = state;
  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" /> {summary.ok ? 'Done' : 'Stopped'}
      </div>
      <h1>{headline(summary)}</h1>
      <p>{details(summary).join(' ')}</p>
      {summary.journal && summary.status !== 'partial' && summary.status !== 'completed' && (
        <p className="running-note">
          What happened is recorded in <code>{summary.journal}</code> inside the folder.
        </p>
      )}
      <Recovery summary={summary} />
      <div className="bottombar">
        <div className="summary">
          <button className="ghost" onClick={() => setShowLog((x) => !x)} aria-expanded={showLog}>
            {showLog ? 'Hide activity' : 'View activity'}
          </button>
        </div>
        <div className="actions">
          <button className="primary" onClick={onStartOver}>
            Organize another folder
          </button>
        </div>
      </div>
      {showLog && <LiveLog events={state.events} />}
    </section>
  );
}
