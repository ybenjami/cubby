export function Header() {
  return (
    <header className="app-header">
      <div className="mark">
        <svg width="20" height="20">
          <use href="#i-cubbies" />
        </svg>
      </div>
      <div>
        <div className="wordmark">Cubby</div>
        <div className="tagline">Organize a folder in one click.</div>
      </div>
    </header>
  );
}
