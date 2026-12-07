import { categoryGlyphId } from '../icons/Sprite';
import type { ProposedCategory } from '../types';

interface Props {
  category: ProposedCategory;
  currentName: string;
  onRename: (to: string) => void;
  fullWidth?: boolean;
}

export function CategoryCard({ category, currentName, onRename, fullWidth }: Props) {
  const glyph = categoryGlyphId(currentName);
  return (
    <div className={fullWidth ? 'cat full-width' : 'cat'}>
      <div className="top">
        <div className="glyph">
          <svg width="18" height="18">
            <use href={`#${glyph}`} />
          </svg>
        </div>
        <input
          className="name"
          value={currentName}
          onChange={(e) => onRename(e.target.value)}
          aria-label={`Category name for ${category.name}`}
          spellCheck={false}
        />
        <div className="n">{category.fileCount} files</div>
      </div>
      <div className="samples">
        {category.sampleFiles.slice(0, 5).map((file) => (
          <span key={file} title={file}>
            {file}
          </span>
        ))}
      </div>
    </div>
  );
}
