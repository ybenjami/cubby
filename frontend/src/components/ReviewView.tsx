import { HeroCard } from './HeroCard';
import { CategoryCard } from './CategoryCard';
import { SensitiveCard } from './SensitiveCard';
import { BottomBar } from './BottomBar';
import { displayName, reviewSummary, type UiState } from '../state';
import type { SensitiveAction } from '../types';

interface Props {
  state: UiState & { kind: 'review' };
  onRename: (from: string, to: string) => void;
  onDecide: (file: string, decision: SensitiveAction) => void;
  onConfirm: () => void;
  onStartOver: () => void;
}

export function ReviewView({ state, onRename, onDecide, onConfirm, onStartOver }: Props) {
  const { plan, folder, renames, decisions } = state;
  const { files, categories } = reviewSummary(state);
  const categoryNames = [
    ...plan.categories.map((c) => displayName(renames, c.name)),
    'CONFIDENTIAL',
  ];

  // The final category stretches full-width when there is an odd count.
  const lastIdx = plan.categories.length - 1;
  const lastShouldBeFull = plan.categories.length % 2 === 1;

  return (
    <>
      <HeroCard folder={folder} log={plan.preflightLog} />

      <div className="section-head">
        <h2>
          Cubbies <span className="n">{plan.categories.length}</span>
        </h2>
        <div className="hint">Click any name to rename.</div>
      </div>

      <div className="cats">
        {plan.categories.map((cat, idx) => (
          <CategoryCard
            key={cat.name}
            category={cat}
            currentName={displayName(renames, cat.name)}
            onRename={(to) => onRename(cat.name, to)}
            fullWidth={lastShouldBeFull && idx === lastIdx}
          />
        ))}
      </div>

      {plan.sensitiveFiles.length > 0 && (
        <div className="sens-wrap">
          <h3>
            {plan.sensitiveFiles.length === 1
              ? 'A file needs your call'
              : `${plan.sensitiveFiles.length} files need your call`}
          </h3>
          <p className="lead">
            These look sensitive. We didn't peek — you decide what happens to them.
          </p>
          {plan.sensitiveFiles.map((file) => (
            <SensitiveCard
              key={file.name}
              file={file}
              categoryOptions={categoryNames}
              decision={decisions[file.name] ?? { action: 'leave' }}
              onDecide={(decision) => onDecide(file.name, decision)}
            />
          ))}
        </div>
      )}

      <BottomBar
        fileCount={files}
        cubbyCount={categories}
        onStartOver={onStartOver}
        onConfirm={onConfirm}
        confirmLabel={`Confirm and move ${files} files`}
      />
    </>
  );
}
