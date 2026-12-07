import type { PreflightLog } from '../types';

interface Props {
  folder: string;
  log: PreflightLog;
}

export function HeroCard({ folder, log }: Props) {
  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" /> Review
      </div>
      <h1>Here's your plan.</h1>
      <p>Rename anything that feels off, then confirm.</p>

      <div className="folder-chip">
        <span className="ico">
          <svg width="14" height="14">
            <use href="#i-folder" />
          </svg>
        </span>
        <span>{folder}</span>
        <span className="count">· {log.fileCount} files</span>
      </div>

      <div className="receipt">
        <span className="stat">
          <b>{log.fileCount}</b>files flattened
        </span>
        <span className="stat">
          <b>{log.emptyRemoved}</b>empty folders removed
        </span>
        <span className="stat">
          <b>{log.collisionsResolved}</b>name collisions resolved
        </span>
      </div>
    </section>
  );
}
