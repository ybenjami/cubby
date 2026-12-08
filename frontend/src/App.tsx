import { useEffect } from 'react';
import { IconSprite } from './icons/Sprite';
import { Header } from './components/Header';
import { RestView } from './components/RestView';
import { ReviewView } from './components/ReviewView';
import { ExecutingView } from './components/ExecutingView';
import { DoneView } from './components/DoneView';
import { useOrganize } from './useOrganize';
import { defaultFolder } from './api';
import './styles/tokens.css';
import './styles/app.css';

export function App() {
  const { state, setFolder, organize, rename, decide, confirm, cancelRun, startOver } =
    useOrganize(defaultFolder());

  // Keyboard: ⌘↵ / Ctrl+↵ confirms from the review screen.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        if (state.kind === 'rest') {
          event.preventDefault();
          void organize();
        } else if (state.kind === 'review') {
          event.preventDefault();
          void confirm();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.kind, organize, confirm]);

  return (
    <>
      <IconSprite />
      <main className="page">
        <Header />
        {state.kind === 'rest' && (
          <RestView
            folder={state.folder}
            onFolderChange={setFolder}
            onOrganize={organize}
            error={state.error}
          />
        )}
        {state.kind === 'proposing' && (
          <section className="hero">
            <div className="eyebrow">
              <span className="dot" /> Thinking
            </div>
            <h1>Looking through your folder…</h1>
            <p>
              Reading your folder and sketching cubbies. Nothing moves yet. Takes up to about 20
              seconds.
            </p>
          </section>
        )}
        {state.kind === 'review' && (
          <ReviewView
            state={state}
            onRename={rename}
            onDecide={decide}
            onConfirm={confirm}
            onStartOver={startOver}
          />
        )}
        {state.kind === 'executing' && <ExecutingView state={state} onCancel={cancelRun} />}
        {state.kind === 'done' && <DoneView state={state} onStartOver={startOver} />}
      </main>
    </>
  );
}
