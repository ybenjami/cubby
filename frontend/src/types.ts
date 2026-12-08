// Mirror of the server-side shapes used across the propose + execute APIs.
// Kept duplicated by hand (one local app, two workspaces) rather than
// extracting into a shared type package.

// What the proposal found. Nothing has moved when this is shown.
export interface InventorySummary {
  fileCount: number;
  nestedFiles: number;
  folders: number;
  duplicateNames: number;
  skipped: number;
}

export interface ProposedCategory {
  name: string;
  fileCount: number;
  sampleFiles: string[];
}

export interface SensitiveFile {
  id: string;
  name: string;
  path: string;
  reason: string;
}

export interface ProposedPlan {
  inventory: InventorySummary;
  categories: ProposedCategory[];
  sensitiveFiles: SensitiveFile[];
}

export interface RecoveryItem {
  from?: string;
  to?: string;
  path?: string;
  message: string;
}

export type ProposeError =
  | 'not-a-directory'
  | 'refused-system-path'
  | 'not-found'
  | 'outside-allowed-root'
  | 'protected-folder'
  | 'too-many-files'
  | 'model-failed'
  | 'recovery-needed'
  | 'unauthorized'
  | 'internal-error'
  | 'no-model';

export type SensitiveAction = { action: 'leave' } | { action: 'move'; category: string };

export type ToolName = 'create_subdirectory' | 'move_file' | 'remove_empty_subdirectory';

export interface ToolStarted {
  callId: string;
  tool: ToolName;
  arguments: Record<string, unknown>;
}

export type OperationStatus = 'ok' | 'partial' | 'failed' | 'skipped';

export interface ToolFinished {
  callId: string;
  ok: boolean;
  status: OperationStatus;
  durationMs: number;
  result?: unknown;
  error?: string;
}

export type RunStatus = 'completed' | 'cancelled' | 'failed' | 'partial';

export interface RunFinished {
  ok: boolean;
  status: RunStatus;
  reason?: 'cancelled' | 'tool-error' | 'partial-move' | 'journal-unavailable' | 'internal-error';
  moved: number;
  alreadyInPlace: number;
  folders: number;
  foldersRemoved: number;
  sensitiveHandled: number;
  durationMs: number;
  memorySaved: boolean;
  warning?: string;
  journal?: string;
  failure?: { from?: string; to?: string; path?: string; error: string };
  recovery?: RecoveryItem[];
}

export type ExecuteEvent =
  | { type: 'tool_started'; data: ToolStarted }
  | { type: 'tool_finished'; data: ToolFinished }
  | { type: 'run_finished'; data: RunFinished };
