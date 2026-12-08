import { LiveLog } from './LiveLog';
import type { UiState } from '../state';

interface Props {
  state: UiState & { kind: 'executing' };
  onCancel: () => void;
}

export function ExecutingView({ state, onCancel }: Props) {
  const totalFiles = state.plan.categories.reduce((sum, c) => sum + c.fileCount, 0);
  const movedSoFar = state.events.filter(
    (e) => e.type === 'tool_finished' && e.data.callId.startsWith('move') && e.data.status === 'ok',
  ).length;
  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" /> Organizing
      </div>
      <h1>{state.cancelling ? 'Stopping…' : 'Moving your files.'}</h1>
      <p className="running-note">
        <b>{movedSoFar}</b> of <b>{totalFiles}</b> files moved so far.
      </p>
      <LiveLog events={state.events} />
      <div className="bottombar">
        <div className="summary" aria-live="polite">
          {state.cancelling
            ? 'Cancelling after the current operation…'
            : 'You can cancel; files already moved stay moved.'}
        </div>
        <div className="actions">
          <button className="ghost" onClick={onCancel} disabled={state.cancelling}>
            Cancel
          </button>
        </div>
      </div>
    </section>
  );
}
