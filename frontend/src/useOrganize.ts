import { useCallback, useReducer, useRef } from 'react';
import { cancel, executeStream, propose, type ProposeFailure } from './api';
import { initialState, reducer } from './state';
import type { SensitiveAction } from './types';

function recoveryMessage(runs: ProposeFailure['runs']): string {
  const run = runs?.[0];
  if (!run) return 'An earlier run did not finish cleanly. Nothing was changed.';
  const where = run.items
    .map((item) => (item.from && item.to ? `${item.from} and ${item.to}` : (item.path ?? '')))
    .filter((text) => text.length > 0)
    .join('; ');
  return (
    `An earlier run left files in an uncertain state${where ? ` (${where})` : ''}. ` +
    `Check those paths, then delete ${run.journal} inside the folder to organize it again. ` +
    'Nothing was changed.'
  );
}

const PROPOSE_MESSAGES: Record<string, string> = {
  'not-a-directory': 'That path is not a directory.',
  'refused-system-path': "Cubby won't touch system folders.",
  'not-found': "That folder doesn't exist.",
  'outside-allowed-root': 'Cubby only organizes folders inside your home folder.',
  'protected-folder':
    'Cubby leaves hidden folders, app data and code repositories alone. Pick another folder.',
  unauthorized: 'Cubby lost its connection to the server. Reload the page and try again.',
};

function readableProposeError(result: ProposeFailure): string {
  switch (result.reason) {
    case 'too-many-files':
      return `Too many files (${result.fileCount ?? 'over 500'}). Pick a smaller folder.`;
    case 'no-model':
      return result.message ?? 'OPENAI_API_KEY is not set.';
    case 'model-failed':
      return "The model didn't return a usable plan. Nothing was changed. Try again.";
    case 'recovery-needed':
      return recoveryMessage(result.runs);
    default:
      return Object.hasOwn(PROPOSE_MESSAGES, result.reason)
        ? PROPOSE_MESSAGES[result.reason]!
        : (result.message ?? 'Something went wrong.');
  }
}

export interface UseOrganizeResult {
  state: ReturnType<typeof reducer>;
  setFolder: (folder: string) => void;
  organize: () => Promise<void>;
  rename: (from: string, to: string) => void;
  decide: (fileId: string, decision: SensitiveAction) => void;
  confirm: () => Promise<void>;
  cancelRun: () => Promise<void>;
  startOver: () => void;
}

export function useOrganize(defaultFolder: string): UseOrganizeResult {
  const [state, dispatch] = useReducer(reducer, defaultFolder, initialState);
  const streamController = useRef<AbortController | null>(null);

  const setFolder = useCallback((folder: string) => dispatch({ type: 'SET_FOLDER', folder }), []);

  const organize = useCallback(async () => {
    const current = state;
    if (current.kind !== 'rest') return;
    dispatch({ type: 'START_PROPOSE' });
    const result = await propose(current.folder);
    if ('ok' in result) {
      dispatch({ type: 'PROPOSE_ERR', message: readableProposeError(result) });
      return;
    }
    dispatch({ type: 'PROPOSE_OK', plan: result });
  }, [state]);

  const rename = useCallback(
    (from: string, to: string) => dispatch({ type: 'RENAME', from, to }),
    [],
  );
  const decide = useCallback(
    (fileId: string, decision: SensitiveAction) => dispatch({ type: 'DECIDE', fileId, decision }),
    [],
  );

  const confirm = useCallback(async () => {
    if (state.kind !== 'review') return;
    const { renames, decisions } = state;
    dispatch({ type: 'START_EXECUTE' });
    const controller = new AbortController();
    streamController.current = controller;
    try {
      let finished = false;
      for await (const event of executeStream(
        { renames, sensitiveDecisions: decisions },
        controller.signal,
      )) {
        if (event.type === 'run_finished') finished = true;
        dispatch({ type: 'EVENT', event });
      }
      if (!finished) {
        dispatch({
          type: 'EXECUTE_ERR',
          message:
            'The run ended without a final report. Some files may have moved; check the folder and its .cubby/journal before organizing again.',
        });
      }
    } catch (error) {
      dispatch({
        type: 'EXECUTE_ERR',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      streamController.current = null;
    }
  }, [state]);

  const cancelRun = useCallback(async () => {
    dispatch({ type: 'MARK_CANCELLING' });
    await cancel();
  }, []);

  const startOver = useCallback(() => dispatch({ type: 'START_OVER' }), []);

  return { state, setFolder, organize, rename, decide, confirm, cancelRun, startOver };
}
