import type { InventorySummary } from '../types';

interface Props {
  folder: string;
  inventory: InventorySummary;
}

// Everything here describes the folder as it is: nothing has moved yet.
export function HeroCard({ folder, inventory }: Props) {
  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" /> Review
      </div>
      <h1>Here's your plan.</h1>
      <p>Nothing has moved yet. Rename anything that feels off, then confirm.</p>

      <div className="folder-chip">
        <span className="ico">
          <svg width="14" height="14">
            <use href="#i-folder" />
          </svg>
        </span>
        <span>{folder}</span>
        <span className="count">· {inventory.fileCount} files</span>
      </div>

      <div className="receipt">
        <span className="stat">
          <b>{inventory.nestedFiles}</b>files in subfolders
        </span>
        <span className="stat">
          <b>{inventory.folders}</b>subfolders to tidy if emptied
        </span>
        <span className="stat">
          <b>{inventory.duplicateNames}</b>duplicate names kept as “name (2)”
        </span>
      </div>
    </section>
  );
}
