import { useCallback, useReducer, useRef } from 'react';
import { cancel, executeStream, propose } from './api';
import { initialState, reducer } from './state';
import type { SensitiveAction } from './types';

function readableProposeError(result: {
  reason: string;
  message?: string;
  fileCount?: number;
}): string {
  switch (result.reason) {
    case 'not-a-directory':
      return 'That path is not a directory.';
    case 'refused-system-path':
      return "Cubby won't touch system folders.";
    case 'not-found':
      return "That folder doesn't exist.";
    case 'too-many-files':
      return `Too many files (${result.fileCount ?? 'over 500'}). Pick a smaller folder.`;
    case 'no-model':
      return result.message ?? 'OPENAI_API_KEY is not set.';
    default:
      return result.message ?? 'Something went wrong.';
  }
}

export interface UseOrganizeResult {
  state: ReturnType<typeof reducer>;
  setFolder: (folder: string) => void;
  organize: () => Promise<void>;
  rename: (from: string, to: string) => void;
  decide: (file: string, decision: SensitiveAction) => void;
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
    (file: string, decision: SensitiveAction) => dispatch({ type: 'DECIDE', file, decision }),
    [],
  );

  const confirm = useCallback(async () => {
    if (state.kind !== 'review') return;
    const { renames, decisions } = state;
    dispatch({ type: 'START_EXECUTE' });
    const controller = new AbortController();
    streamController.current = controller;
    try {
      for await (const event of executeStream(
        { renames, sensitiveDecisions: decisions },
        controller.signal,
      )) {
        dispatch({ type: 'EVENT', event });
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
