// Mirror of the server-side shapes used across the propose + execute APIs.
// Kept duplicated by hand (one local app, two workspaces) rather than
// extracting into a shared type package.

export interface PreflightLog {
  fileCount: number;
  flattened: number;
  emptyRemoved: number;
  collisionsResolved: number;
}

export interface ProposedCategory {
  name: string;
  fileCount: number;
  sampleFiles: string[];
}

export interface SensitiveFile {
  name: string;
  reason: string;
}

export interface ProposedPlan {
  preflightLog: PreflightLog;
  categories: ProposedCategory[];
  sensitiveFiles: SensitiveFile[];
}

export type ProposeError =
  | 'not-a-directory'
  | 'refused-system-path'
  | 'not-found'
  | 'too-many-files'
  | 'internal-error'
  | 'no-model';

export type SensitiveAction = { action: 'leave' } | { action: 'move'; category: string };

export interface ToolStarted {
  callId: string;
  tool: 'create_subdirectory' | 'move_file';
  arguments: Record<string, unknown>;
}

export interface ToolFinished {
  callId: string;
  ok: boolean;
  durationMs: number;
  result?: unknown;
  error?: string;
}

export interface RunFinished {
  ok: boolean;
  moved: number;
  folders: number;
  sensitiveHandled: number;
  durationMs: number;
  reason?: 'cancelled' | 'tool-error';
}

export type ExecuteEvent =
  | { type: 'tool_started'; data: ToolStarted }
  | { type: 'tool_finished'; data: ToolFinished }
  | { type: 'run_finished'; data: RunFinished };
