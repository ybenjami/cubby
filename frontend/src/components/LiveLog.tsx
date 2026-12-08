import { useEffect, useRef } from 'react';
import type { ExecuteEvent, OperationStatus, ToolFinished, ToolStarted } from '../types';

interface Props {
  events: ExecuteEvent[];
}

interface Row {
  callId: string;
  tool: ToolStarted['tool'];
  args: string;
  status: 'running' | OperationStatus;
  durationMs?: number;
  error?: string;
}

const ROW_CLASS: Record<Row['status'], string> = {
  running: 'row',
  ok: 'row',
  skipped: 'row skip',
  failed: 'row err',
  partial: 'row partial',
};

function summarizeArgs(args: Record<string, unknown>): string {
  if ('from' in args && 'to' in args) return `${args.from as string} → ${args.to as string}`;
  if ('path' in args) return args.path as string;
  return JSON.stringify(args);
}

function foldRows(events: ExecuteEvent[]): Row[] {
  const rows = new Map<string, Row>();
  for (const event of events) {
    if (event.type === 'tool_started') {
      const data = event.data as ToolStarted;
      rows.set(data.callId, {
        callId: data.callId,
        tool: data.tool,
        args: summarizeArgs(data.arguments),
        status: 'running',
      });
    } else if (event.type === 'tool_finished') {
      const data = event.data as ToolFinished;
      const existing = rows.get(data.callId);
      if (existing) {
        existing.status = data.status;
        existing.durationMs = data.durationMs;
        existing.error = data.error;
      }
    }
  }
  return [...rows.values()];
}

export function LiveLog({ events }: Props) {
  const rows = foldRows(events);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Sticky-bottom: only auto-scroll if the user is already near the bottom.
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  return (
    <div className="livelog" ref={ref} aria-live="polite" aria-label="activity log">
      {rows.map((row) => (
        <div key={row.callId} className={ROW_CLASS[row.status]} data-status={row.status}>
          <div className="tool">{row.tool}</div>
          <div className="args">
            <code>{row.args}</code>
          </div>
          <div className="dur">{row.status === 'running' ? '…' : `${row.durationMs ?? 0} ms`}</div>
          {(row.status === 'partial' || row.status === 'failed') && row.error && (
            <div className="note">{row.error}</div>
          )}
        </div>
      ))}
    </div>
  );
}
