interface Props {
  fileCount: number;
  cubbyCount: number;
  onStartOver: () => void;
  onConfirm: () => void;
  disabled?: boolean;
  confirmLabel?: string;
}

export function BottomBar({
  fileCount,
  cubbyCount,
  onStartOver,
  onConfirm,
  disabled,
  confirmLabel,
}: Props) {
  const label = confirmLabel ?? `Confirm and move ${fileCount} files`;
  return (
    <div className="bottombar">
      <div className="summary">
        Ready to move <b>{fileCount}</b> files into <b>{cubbyCount}</b> cubbies.
      </div>
      <div className="actions">
        <button className="ghost" onClick={onStartOver}>
          Start over
        </button>
        <button className="primary" onClick={onConfirm} disabled={disabled}>
          {label}
        </button>
      </div>
    </div>
  );
}
