import { useEffect, useRef, useState } from 'react';

interface Props {
  folder: string;
  onFolderChange: (folder: string) => void;
  onOrganize: () => void;
  error?: string;
}

export function RestView({ folder, onFolderChange, onOrganize, error }: Props) {
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const canOrganize = folder.trim().length > 0;

  // Rest is the one-input landing screen; focus the folder field so the user
  // can type straight away. A programmatic call avoids the autoFocus prop.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <section className="hero">
      <div className="eyebrow">
        <span className="dot" />
        Rest
      </div>
      <h1>Pick a folder to tidy.</h1>
      <p>
        Cubby groups the files inside, including those in subfolders. Nothing moves until you
        confirm the plan.
      </p>
      <div className="folder-input">
        <input
          ref={inputRef}
          type="text"
          value={folder}
          placeholder="/Users/you/Downloads"
          onChange={(e) => onFolderChange(e.target.value)}
          onBlur={() => setTouched(true)}
          aria-label="folder path"
        />
        <button className="primary" disabled={!canOrganize} onClick={onOrganize}>
          Organize
        </button>
      </div>
      {error && touched !== null && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
