import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type WatchScope = 'all' | 'running' | 'off';

export type WatchConfig = {
  scope: WatchScope;
  intervalMs: number;
};

export type WatchState = {
  version: 1;
  projects: Record<string, { lastIid: number; project: string }>;
};

export type WatchStateStore = {
  load: () => Promise<WatchState>;
  save: (state: WatchState) => Promise<void>;
};

export type NewMr = {
  iid: number;
  title: string;
  web_url: string;
  source_branch: string;
  target_branch: string;
};

export type NotificationMessage = {
  title: string;
  body: string;
  tag: string;
};

export type NotificationDelivery = {
  title: string;
  body: string;
  tag: string;
  delivered: boolean | null;
  reason?: string;
};

export const TITLE_MAX = 120;
export const BODY_MAX = 500;
export const TAG_MAX = 128;
export const MAX_NOTIFICATIONS_PER_CYCLE = 5;

const INTERVAL_CHOICES_MINUTES = [1, 2, 5, 10] as const;
const DEFAULT_INTERVAL_MINUTES = 2;

export function emptyWatchState(): WatchState {
  return { version: 1, projects: {} };
}

export function parseWatchConfig(settings: Record<string, string>): WatchConfig {
  const scopeRaw = (settings['notify-scope'] ?? 'all').trim();
  const scope: WatchScope = scopeRaw === 'running' || scopeRaw === 'off' ? scopeRaw : 'all';
  const minutes = Number((settings['notify-interval'] ?? String(DEFAULT_INTERVAL_MINUTES)).trim());
  const intervalMinutes = (INTERVAL_CHOICES_MINUTES as readonly number[]).includes(minutes)
    ? minutes
    : DEFAULT_INTERVAL_MINUTES;
  return { scope, intervalMs: intervalMinutes * 60_000 };
}

export function projectKey(host: string, project: string): string {
  return `${host}\n${project}`;
}

export function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function sanitizeState(raw: unknown): WatchState {
  if (!raw || typeof raw !== 'object') return emptyWatchState();
  const input = raw as { version?: unknown; projects?: unknown };
  if (input.version !== 1 || !input.projects || typeof input.projects !== 'object') {
    return emptyWatchState();
  }
  const projects: WatchState['projects'] = {};
  for (const [key, value] of Object.entries(input.projects as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as { lastIid?: unknown; project?: unknown };
    if (typeof entry.lastIid !== 'number' || !Number.isFinite(entry.lastIid) || entry.lastIid < 0) continue;
    if (typeof entry.project !== 'string' || !entry.project) continue;
    projects[key] = { lastIid: Math.floor(entry.lastIid), project: entry.project };
  }
  return { version: 1, projects };
}

export function createFileWatchStateStore(filePath: string): WatchStateStore {
  return {
    async load() {
      try {
        const text = await readFile(filePath, 'utf8');
        return sanitizeState(JSON.parse(text));
      } catch {
        return emptyWatchState();
      }
    },
    async save(state) {
      await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
      const tmp = `${filePath}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(state)}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(tmp, filePath);
    },
  };
}

export function createMemoryWatchStateStore(initial: WatchState = emptyWatchState()): WatchStateStore & {
  snapshot: () => WatchState;
} {
  let current = sanitizeState(initial);
  return {
    async load() {
      return JSON.parse(JSON.stringify(current)) as WatchState;
    },
    async save(state) {
      current = JSON.parse(JSON.stringify(state)) as WatchState;
    },
    snapshot: () => JSON.parse(JSON.stringify(current)) as WatchState,
  };
}

/**
 * Build at most five notifications for newly observed open merge requests.
 * One per project (up to four), then a combined note for any remaining projects.
 */
export function buildNotifications(
  groups: Array<{ project: string; mrs: NewMr[] }>,
): NotificationMessage[] {
  const nonEmpty = groups.filter((group) => group.mrs.length > 0);
  if (nonEmpty.length === 0) return [];

  const out: NotificationMessage[] = [];
  const direct = nonEmpty.slice(0, MAX_NOTIFICATIONS_PER_CYCLE - 1);
  for (const group of direct) {
    const count = group.mrs.length;
    const title =
      count === 1
        ? `New merge request !${group.mrs[0]?.iid} in ${group.project}`
        : `${count} new merge requests in ${group.project}`;
    const body = group.mrs.map((mr) => `!${mr.iid} ${mr.title}`).join(' · ');
    out.push({
      title: clip(title, TITLE_MAX),
      body: clip(body, BODY_MAX),
      tag: clip(`gitlab-mr:${group.project}`, TAG_MAX),
    });
  }

  const rest = nonEmpty.slice(MAX_NOTIFICATIONS_PER_CYCLE - 1);
  if (rest.length > 0) {
    if (rest.length === 1) {
      const group = rest[0]!;
      const count = group.mrs.length;
      const title =
        count === 1
          ? `New merge request !${group.mrs[0]?.iid} in ${group.project}`
          : `${count} new merge requests in ${group.project}`;
      const body = group.mrs.map((mr) => `!${mr.iid} ${mr.title}`).join(' · ');
      out.push({
        title: clip(title, TITLE_MAX),
        body: clip(body, BODY_MAX),
        tag: clip(`gitlab-mr:${group.project}`, TAG_MAX),
      });
    } else {
      const total = rest.reduce((sum, group) => sum + group.mrs.length, 0);
      const title = `${total} new merge requests in ${rest.length} more projects`;
      const body = rest
        .map((group) => `${group.project}: ${group.mrs.map((mr) => `!${mr.iid} ${mr.title}`).join(', ')}`)
        .join(' · ');
      out.push({
        title: clip(title, TITLE_MAX),
        body: clip(body, BODY_MAX),
        tag: 'gitlab-mr:more',
      });
    }
  }

  return out.slice(0, MAX_NOTIFICATIONS_PER_CYCLE);
}
