import type { SensitiveAction, SensitiveFile } from '../types';

interface Props {
  file: SensitiveFile;
  categoryOptions: string[]; // category names including CONFIDENTIAL
  decision: SensitiveAction;
  onDecide: (decision: SensitiveAction) => void;
}

function tagFor(reason: string): string {
  if (reason.startsWith('contains')) return 'content match';
  return 'name match';
}

export function SensitiveCard({ file, categoryOptions, decision, onDecide }: Props) {
  const name = `s-${file.id}`;
  const isLeave = decision.action === 'leave';
  const isMoveTo = (cat: string) => decision.action === 'move' && decision.category === cat;

  return (
    <div className="sens-card">
      <div className="top">
        <div className="name">{file.name}</div>
        <div className="tag">{tagFor(file.reason)}</div>
      </div>
      {file.path !== file.name && <div className="path">{file.path}</div>}
      <div className="reason">{file.reason}</div>
      <div className="pick" role="radiogroup" aria-label={`What to do with ${file.path}`}>
        <label className={isLeave ? 'on' : ''}>
          <input
            type="radio"
            name={name}
            checked={isLeave}
            onChange={() => onDecide({ action: 'leave' })}
          />
          Leave in place
        </label>
        {categoryOptions.map((cat) => (
          <label key={cat} className={isMoveTo(cat) ? 'on' : ''}>
            <input
              type="radio"
              name={name}
              checked={isMoveTo(cat)}
              onChange={() => onDecide({ action: 'move', category: cat })}
            />
            Move to {cat === 'CONFIDENTIAL' ? 'CONFIDENTIAL/' : cat}
          </label>
        ))}
      </div>
    </div>
  );
}
