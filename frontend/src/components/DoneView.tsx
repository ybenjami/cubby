import { useState } from 'react';
import { LiveLog } from './LiveLog';
import type { UiState } from '../state';

interface Props {
  state: UiState & { kind: 'done' };
  onStartOver: () => void;
}

export function DoneView({ state, onStartOver }: Props) {
  const [showLog, setShowLog] = useState(false);
  const { summary } = state;
  const seconds = (summary.durationMs / 1000).toFixed(1);
  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" /> Done
      </div>
      <h1>
        {summary.ok
          ? `Moved ${summary.moved} files into ${summary.folders} folders in ${seconds} s.`
          : summary.reason === 'cancelled'
            ? `Cancelled. ${summary.moved} files moved into ${summary.folders} folders.`
            : `Something stopped the run after ${summary.moved} files.`}
      </h1>
      <p>
        {summary.sensitiveHandled > 0
          ? `${summary.sensitiveHandled} sensitive files handled per your call.`
          : 'No sensitive files needed a call.'}
      </p>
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
