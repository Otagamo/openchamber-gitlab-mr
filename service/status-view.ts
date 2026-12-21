import type { GuestStatusRow, GuestStatusView } from '@openchamber/sdk';
import type { MergeRequest } from './gitlab.ts';

export type StatusViewInput =
  | { kind: 'config'; message: string }
  | { kind: 'error'; message: string; tone?: 'warning' | 'error' }
  | { kind: 'ok'; project: string; mrs: MergeRequest[]; total: number | null };

const ROWS_SHOWN = 15;
const MAX_ROWS = 16;
const LABEL_MAX = 60;
const TITLE_MAX = 200;
const NOTE_MAX = 300;
const SUMMARY_MAX = 60;
const TOOLTIP_MAX = 200;

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function note(id: string, text: string, tone: 'muted' | 'info' | 'warning' | 'error'): GuestStatusRow {
  return { kind: 'note', id, text: clip(text, NOTE_MAX), tone };
}

function mrRow(mr: MergeRequest): GuestStatusRow {
  const title = clip(mr.title, TITLE_MAX);
  const branch = mr.source_branch ? ` · ${mr.source_branch}` : '';
  const author = mr.author ? `@${mr.author}` : '';
  return {
    kind: 'line',
    id: `mr-${mr.iid}`,
    label: clip(`!${mr.iid}${branch}`, LABEL_MAX),
    icon: 'git-merge-line',
    dot: mr.draft ? 'muted' : 'success',
    content: {
      kind: 'chips',
      chips: [
        {
          id: `open-${mr.iid}`,
          label: clip(title, LABEL_MAX),
          tone: mr.draft ? 'muted' : 'accent',
          url: mr.web_url,
        },
      ],
    },
    ...(mr.draft ? { badge: { label: 'Draft', tone: 'warning' as const } } : {}),
    tooltip: clip(`${title} — ${[author, `${mr.source_branch} → ${mr.target_branch}`].filter(Boolean).join(' · ')}`, TOOLTIP_MAX),
  };
}

/** Build the native Work Status section the app draws from GET /status. */
export function buildStatusView(input: StatusViewInput): GuestStatusView {
  const controls = [{ kind: 'button' as const, id: 'refresh', label: 'Atualizar' }];

  if (input.kind === 'config') {
    return { rows: [note('config', input.message, 'warning')], controls };
  }
  if (input.kind === 'error') {
    return { rows: [note('api-error', input.message, input.tone ?? 'warning')], controls };
  }

  const shown = input.mrs.slice(0, ROWS_SHOWN);
  const rows: GuestStatusRow[] = shown.map(mrRow);
  if (shown.length === 0) {
    rows.push(note('empty', 'Nenhum merge request aberto neste projeto.', 'muted'));
  } else if (input.total != null && input.total > input.mrs.length) {
    if (rows.length < MAX_ROWS) {
      rows.push(note('more', `+${input.total - input.mrs.length} merge requests abertos no GitLab.`, 'muted'));
    }
  }

  const count = input.total ?? input.mrs.length;
  const summary = clip(`${count} aberto${count === 1 ? '' : 's'} · ${input.project}`, SUMMARY_MAX);
  return {
    rows: rows.slice(0, MAX_ROWS),
    controls,
    ...(summary ? { summary } : {}),
  };
}

export const statusViewLimits = { ROWS_SHOWN, MAX_ROWS, LABEL_MAX, TITLE_MAX, NOTE_MAX, SUMMARY_MAX, TOOLTIP_MAX } as const;
