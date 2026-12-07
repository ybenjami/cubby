// Inline SVG sprite lifted from docs/mockups/final.html.
// Rendered once at the app root; every icon is referenced with
// `<svg><use href="#i-..."/></svg>`.

export function IconSprite() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <defs>
        <symbol
          id="i-cubbies"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="8" height="8" rx="1.75" />
          <rect x="13" y="3" width="8" height="8" rx="1.75" />
          <rect x="3" y="13" width="8" height="8" rx="1.75" />
          <rect x="13" y="13" width="8" height="8" rx="1.75" />
        </symbol>
        <symbol
          id="i-folder"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
        </symbol>
        <symbol
          id="i-receipt"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 21V5a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16l3-2 3 2 3-2 3 2z" />
          <path d="M9 8h6" />
          <path d="M9 12h6" />
          <path d="M9 16h4" />
        </symbol>
        <symbol
          id="i-image"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect width="18" height="18" x="3" y="3" rx="2.5" />
          <circle cx="9" cy="9" r="2" />
          <path d="m21 15-3.1-3.1a2 2 0 0 0-2.814.014L6 21" />
        </symbol>
        <symbol
          id="i-package"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
          <path d="M3.3 7 12 12l8.7-5" />
          <path d="M12 22V12" />
        </symbol>
        <symbol
          id="i-file"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <path d="M9 13h6" />
          <path d="M9 17h4" />
        </symbol>
        <symbol
          id="i-dots"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="6" cy="6" r="1" />
          <circle cx="12" cy="6" r="1" />
          <circle cx="18" cy="6" r="1" />
          <circle cx="6" cy="12" r="1" />
          <circle cx="12" cy="12" r="1" />
          <circle cx="18" cy="12" r="1" />
          <circle cx="6" cy="18" r="1" />
          <circle cx="12" cy="18" r="1" />
          <circle cx="18" cy="18" r="1" />
        </symbol>
      </defs>
    </svg>
  );
}

const CATEGORY_GLYPHS = [
  { match: /receipt|invoice|bill|tax/i, id: 'i-receipt' },
  { match: /screenshot|image|photo|picture/i, id: 'i-image' },
  { match: /installer|package|app|download/i, id: 'i-package' },
  { match: /document|note|markdown|pdf|doc|paper|report/i, id: 'i-file' },
] as const;

// Picks a glyph by category name. Falls back to the 9-dot "other" grid.
export function categoryGlyphId(name: string): string {
  for (const { match, id } of CATEGORY_GLYPHS) {
    if (match.test(name)) return id;
  }
  return 'i-dots';
}
