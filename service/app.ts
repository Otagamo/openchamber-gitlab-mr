import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listMergeRequests,
  type MergeRequest,
  type MergeRequestsResult,
} from './gitlab.ts';
import { resolveGitProject, type ProjectResolution } from './git-remote.ts';
import { buildStatusView, type DisplayScope, type StatusProjectInput } from './status-view.ts';
import {
  readOpenCodeActiveDirectories,
  readOpenCodeProjectDirectories,
  readOpenCodeRecentDirectories,
} from './opencode.ts';
import {
  buildNotifications,
  createFileWatchStateStore,
  emptyWatchState,
  parseWatchConfig,
  projectKey,
  type NotificationDelivery,
  type WatchConfig,
  type WatchScope,
  type WatchStateStore,
} from './notifications.ts';

export type StatusServiceOptions = {
  token: string;
  readSettings: () => Promise<Record<string, string>>;
  fetchImpl?: typeof fetch;
  resolveProject?: (directory: string | null | undefined, preferredHost?: string) => Promise<ProjectResolution>;
  now?: () => number;
  cacheTtlMs?: number;
  timeoutMs?: number;
  perPage?: number;
  logger?: (message: string) => void;
  env?: Record<string, string | undefined>;
  stateFilePath?: string;
  stateStore?: WatchStateStore;
  notify?: (input: {
    title: string;
    body?: string;
    tag?: string;
    showWhenFocused?: boolean;
  }) => Promise<unknown>;
  getWatchDirectories?: (scope: 'all' | 'running') => Promise<string[]>;
  getDisplayDirectories?: (scope: Exclude<DisplayScope, 'current'>, recentMs: number) => Promise<string[]>;
  writeHostSetting?: (
    patch: {
      id: string;
      value: string;
      secret: boolean;
    },
    appOrigin?: string,
  ) => Promise<{ settings?: Record<string, unknown>; secretsSet?: unknown }>;
  watchHeartbeatMs?: number;
};

export type { DisplayScope };

export type DisplayConfig = {
  scope: DisplayScope;
  recentHours: number;
  recentWindowMs: number;
};

type CacheEntry = { at: number; result: MergeRequestsResult };

type Gathered =
  | { kind: 'config'; message: string }
  | { kind: 'error'; message: string; tone: 'warning' | 'error' }
  | {
      kind: 'ok';
      scope: DisplayScope;
      projects: StatusProjectInput[];
      checked: number;
      warnings: string[];
    };

export type PanelMergeRequests =
  | {
      ok: true;
      scope: DisplayScope;
      projects: StatusProjectInput[];
      checked: number;
      total: number;
      warnings: string[];
    }
  | { ok: false; message: string; kind: 'config' | 'error' };

export type WatchNewMergeRequest = {
  project: string;
  iid: number;
  title: string;
  web_url: string;
};

export type WatchCheckResult = {
  ok: boolean;
  ran: boolean;
  scope: WatchScope;
  watched: number;
  baselined: number;
  newMergeRequests: WatchNewMergeRequest[];
  notifications: NotificationDelivery[];
  errors: string[];
  reason?: string;
};

const SETTINGS_DEFAULTS = { hostDefault: 'gitlab.com' };
const BODY_MAX_BYTES = 16_384;
const WATCH_PER_PAGE = 20;
const WATCH_CONCURRENCY = 4;
const WATCH_MAX_DIRECTORIES = 200;
const DEFAULT_HEARTBEAT_MS = 30_000;
const DISPLAY_RECENT_HOURS = [1, 24, 72, 168] as const;
const DISPLAY_DEFAULT_RECENT_HOURS = 24;
const DISPLAY_DEFAULT_SCOPE: DisplayScope = 'recent';
const DISPLAY_MAX_PROJECTS = 50;
const DISPLAY_CONCURRENCY = 4;
const DISPLAY_MULTI_CACHE_TTL_MS = 30_000;
const PUBLIC_SETTING_IDS = [
  'host',
  'display-scope',
  'display-recent-hours',
  'notify-scope',
  'notify-interval',
] as const;
const ALLOWED_SETTING_IDS = [...PUBLIC_SETTING_IDS, 'token'] as const;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function bearerMatches(authorization: string | undefined, expected: string): boolean {
  if (!authorization || !expected || !authorization.startsWith('Bearer ')) return false;
  const provided = Buffer.from(authorization.slice('Bearer '.length), 'utf8');
  const target = Buffer.from(expected, 'utf8');
  return provided.length === target.length && timingSafeEqual(provided, target);
}

function safeSettingSaveError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Host settings endpoint is unavailable.') return message;
  if (/^Host answered HTTP \d{3}\.$/.test(message)) return message;
  return 'Could not save the setting.';
}

function errorTag(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') {
      return `${error.name}:${String(code).slice(0, 24)}`.slice(0, 64);
    }
    return (error.name || 'Error').slice(0, 64);
  }
  return typeof error;
}

function normalizePanelOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > 500) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return null;
  if (url.username || url.password) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin;
}

function publicSettings(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of PUBLIC_SETTING_IDS) {
    if (!Object.hasOwn(raw, id)) continue;
    const value = raw[id];
    if (typeof value === 'string' && value) out[id] = value;
  }
  return out;
}

export function parseDisplayConfig(settings: Record<string, string>): DisplayConfig {
  const scopeRaw = (settings['display-scope'] ?? DISPLAY_DEFAULT_SCOPE).trim();
  const scope: DisplayScope =
    scopeRaw === 'current' || scopeRaw === 'running' || scopeRaw === 'all' ? scopeRaw : 'recent';
  const hoursRaw = Number((settings['display-recent-hours'] ?? String(DISPLAY_DEFAULT_RECENT_HOURS)).trim());
  const recentHours = (DISPLAY_RECENT_HOURS as readonly number[]).includes(hoursRaw)
    ? hoursRaw
    : DISPLAY_DEFAULT_RECENT_HOURS;
  return { scope, recentHours, recentWindowMs: recentHours * 60 * 60 * 1000 };
}

/** Normalize a GitLab host setting (`gitlab.com`, `https://gitlab.wefor.com.br/`). */
export function normalizeHost(value: string | undefined | null): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.pathname && url.pathname !== '/') return null;
  if (url.search || url.hash) return null;
  if (!url.hostname) return null;
  return url.host.toLowerCase();
}

function hostnameOf(host: string): string {
  try {
    return new URL(`https://${host}`).hostname.toLowerCase();
  } catch {
    return host.toLowerCase();
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > BODY_MAX_BYTES) throw new Error('body-too-large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createStatusService(options: StatusServiceOptions) {
  const now = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const perPage = options.perPage ?? 15;
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolveProject =
    options.resolveProject ?? ((directory, preferredHost) => resolveGitProject(directory, undefined, preferredHost));
  const logger = options.logger ?? ((message: string) => process.stderr.write(`${message}\n`));
  const cache = new Map<string, CacheEntry>();

  const env = options.env ?? process.env;
  const observedDirectories = new Set<string>();
  const statePath =
    options.stateFilePath ??
    join(
      env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() || join(tmpdir(), 'openchamber-gitlab-mr'),
      'watch-state.json',
    );
  const stateStore = options.stateStore ?? createFileWatchStateStore(statePath);

  const defaultWatchDirectories = async (scope: 'all' | 'running'): Promise<string[]> => {
    try {
      return scope === 'running'
        ? await readOpenCodeActiveDirectories(env, fetchImpl)
        : await readOpenCodeProjectDirectories(env, fetchImpl);
    } catch (error) {
      logger(`gitlab-mr watch: ${errorTag(error)}`);
      return [...observedDirectories];
    }
  };
  const getWatchDirectories = options.getWatchDirectories ?? defaultWatchDirectories;

  const defaultDisplayDirectories = async (
    scope: Exclude<DisplayScope, 'current'>,
    recentWindowMs: number,
  ): Promise<string[]> => {
    if (scope === 'running') return readOpenCodeActiveDirectories(env, fetchImpl);
    if (scope === 'recent') return readOpenCodeRecentDirectories(env, fetchImpl, now(), recentWindowMs);
    return readOpenCodeProjectDirectories(env, fetchImpl);
  };
  const getDisplayDirectories = options.getDisplayDirectories ?? defaultDisplayDirectories;

  const defaultWriteHostSetting = async (
    patch: {
      id: string;
      value: string;
      secret: boolean;
    },
    appOrigin?: string,
  ): Promise<{ settings?: Record<string, unknown>; secretsSet?: unknown }> => {
    const callback = env.OPENCHAMBER_HOST_CALLBACK_URL?.trim();
    let origin = appOrigin ? normalizePanelOrigin(appOrigin) : '';
    if (!origin && callback) {
      try {
        origin = new URL(callback).origin;
      } catch {
        origin = '';
      }
    }
    if (!origin) throw new Error('Host settings endpoint is unavailable.');
    const response = await fetch(`${origin}/api/guests/gitlab-mr/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(patch),
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      throw new Error(`Host answered HTTP ${response.status}.`);
    }
    const body = (await response.json().catch(() => null)) as
      | { settings?: Record<string, unknown>; secretsSet?: unknown }
      | null;
    return body ?? {};
  };
  const writeHostSetting = options.writeHostSetting ?? defaultWriteHostSetting;

  const fetchProjectList = async (
    host: string,
    token: string,
    project: string,
    ttlMs: number,
  ): Promise<MergeRequestsResult> => {
    const key = projectKey(host, project);
    const cached = cache.get(key);
    if (cached && now() - cached.at < ttlMs) return cached.result;
    const result = await listMergeRequests({
      fetchImpl,
      host,
      token,
      project,
      perPage,
      timeoutMs,
    });
    cache.set(key, { at: now(), result });
    if (cache.size > 300) cache.clear();
    return result;
  };

  const gatherCurrent = async (
    directory: string | null,
    host: string,
    token: string,
    configuredHostname: string,
  ): Promise<Gathered> => {
    if (!directory) {
      return { kind: 'error', message: 'No project open.', tone: 'warning' };
    }

    let project: ProjectResolution;
    try {
      project = await resolveProject(directory, configuredHostname);
    } catch {
      return { kind: 'error', message: "Could not read this project's Git remote.", tone: 'warning' };
    }

    if (!project.ok) {
      const message =
        project.reason === 'not-a-repo'
          ? 'This project is not a Git repository.'
          : project.reason === 'no-remote'
            ? 'No Git repository remote found in this project.'
            : 'No project open.';
      return { kind: 'error', message, tone: 'warning' };
    }

    if (project.host !== configuredHostname) {
      return {
        kind: 'config',
        message: `Remote points to ${project.host}, but the configured host is ${configuredHostname}. Update the host in Settings → Extensions.`,
      };
    }

    const result = await fetchProjectList(host, token, project.project, cacheTtlMs);
    if (!result.ok) {
      return {
        kind: 'error',
        message: result.message,
        tone: result.kind === 'invalid-response' || result.kind === 'server' ? 'error' : 'warning',
      };
    }

    return {
      kind: 'ok',
      scope: 'current',
      projects: [
        {
          project: project.project,
          mrs: result.mrs,
          total: result.total,
          directories: directory ? [directory] : [],
        },
      ],
      checked: 1,
      warnings: [],
    };
  };

  const gatherMulti = async (
    scope: Exclude<DisplayScope, 'current'>,
    directory: string | null,
    recentWindowMs: number,
    host: string,
    token: string,
    configuredHostname: string,
  ): Promise<Gathered> => {
    const warnings: string[] = [];
    let directories: string[];
    try {
      directories = await getDisplayDirectories(scope, recentWindowMs);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      warnings.push(`Could not list projects from OpenCode: ${detail}`);
      const fallback = directory ? [directory] : [...observedDirectories];
      if (fallback.length === 0) {
        return { kind: 'error', message: warnings[0]!, tone: 'warning' };
      }
      directories = fallback;
    }

    if (scope !== 'running' && directory) {
      const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
      if (!directories.some((item) => (process.platform === 'win32' ? item.toLowerCase() : item) === key)) {
        directories = [directory, ...directories];
      }
    }

    // shortcut: display fetches at most 50 distinct GitLab projects per read; paginate if more are needed.
    const entriesByKey = new Map<string, { key: string; project: string; directories: string[] }>();
    for (const rawDirectory of directories.slice(0, DISPLAY_MAX_PROJECTS)) {
      let resolved: ProjectResolution;
      try {
        resolved = await resolveProject(rawDirectory, configuredHostname);
      } catch {
        continue;
      }
      if (!resolved.ok || resolved.host !== configuredHostname) continue;
      const key = projectKey(host, resolved.project);
      const entry = entriesByKey.get(key);
      if (entry) {
        const normalized = process.platform === 'win32' ? rawDirectory.toLowerCase() : rawDirectory;
        if (!entry.directories.some((item) => (process.platform === 'win32' ? item.toLowerCase() : item) === normalized)) {
          entry.directories.push(rawDirectory);
        }
        continue;
      }
      entriesByKey.set(key, { key, project: resolved.project, directories: [rawDirectory] });
    }
    const entries = [...entriesByKey.values()];

    if (entries.length === 0) {
      if (warnings.length > 0) return { kind: 'error', message: warnings.join(' · '), tone: 'warning' };
      return { kind: 'ok', scope, projects: [], checked: 0, warnings: [] };
    }

    const results = new Array<{ project: string; directories: string[]; result: MergeRequestsResult } | undefined>(
      entries.length,
    );
    let cursor = 0;
    const ttlMs = Math.max(cacheTtlMs, DISPLAY_MULTI_CACHE_TTL_MS);
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor++;
        const entry = entries[index];
        if (!entry) break;
        try {
          results[index] = {
            project: entry.project,
            directories: entry.directories,
            result: await fetchProjectList(host, token, entry.project, ttlMs),
          };
        } catch (error) {
          results[index] = {
            project: entry.project,
            directories: entry.directories,
            result: {
              ok: false,
              kind: 'network',
              status: null,
              message: error instanceof Error ? error.message : 'Could not list merge requests.',
            },
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(DISPLAY_CONCURRENCY, entries.length) }, worker));

    const projects: StatusProjectInput[] = [];
    for (const item of results) {
      if (!item) continue;
      if (item.result.ok) {
        projects.push({
          project: item.project,
          mrs: item.result.mrs,
          total: item.result.total,
          directories: item.directories,
        });
      } else {
        warnings.push(`${item.project}: ${item.result.message}`);
      }
    }
    if (projects.length === 0 && warnings.length > 0) {
      return { kind: 'error', message: warnings.join(' · '), tone: 'error' };
    }
    return { kind: 'ok', scope, projects, checked: entries.length, warnings };
  };

  const gather = async (directory: string | null): Promise<Gathered> => {
    let rawSettings: Record<string, string>;
    try {
      rawSettings = await options.readSettings();
    } catch {
      return { kind: 'error', message: 'Could not read the extension settings.', tone: 'error' };
    }

    const host = normalizeHost(rawSettings.host ?? SETTINGS_DEFAULTS.hostDefault);
    const token = (rawSettings.token ?? '').trim();
    if (!host) {
      return {
        kind: 'config',
        message: 'Invalid host. Use an HTTPS hostname, such as gitlab.com or gitlab.wefor.com.br.',
      };
    }
    if (!token) {
      return {
        kind: 'config',
        message: `Configure the host (${hostnameOf(host)}) and token in Settings → Extensions → GitLab MRs.`,
      };
    }

    const display = parseDisplayConfig(rawSettings);
    if (display.scope === 'current') {
      return gatherCurrent(directory, host, token, hostnameOf(host));
    }
    return gatherMulti(
      display.scope,
      directory,
      display.recentWindowMs,
      host,
      token,
      hostnameOf(host),
    );
  };

  const totalOf = (projects: StatusProjectInput[]): number =>
    projects.reduce((sum, group) => sum + (group.total ?? group.mrs.length), 0);

  const buildView = async (directory: string | null): Promise<unknown> => {
    const state = await gather(directory);
    if (state.kind === 'ok') {
      return buildStatusView({
        kind: 'ok',
        scope: state.scope,
        projects: state.projects,
        warnings: state.warnings,
        checked: state.checked,
      });
    }
    return buildStatusView(state);
  };

  const buildPanel = async (directory: string | null): Promise<PanelMergeRequests> => {
    const state = await gather(directory);
    if (state.kind !== 'ok') return { ok: false, message: state.message, kind: state.kind };
    return {
      ok: true,
      scope: state.scope,
      projects: state.projects,
      checked: state.checked,
      total: totalOf(state.projects),
      warnings: state.warnings,
    };
  };

  const emptyCheck = (scope: WatchScope): WatchCheckResult => ({
    ok: true,
    ran: false,
    scope,
    watched: 0,
    baselined: 0,
    newMergeRequests: [],
    notifications: [],
    errors: [],
  });

  let pollPromise: Promise<WatchCheckResult> | null = null;
  let lastPollAt = 0;
  let watching = false;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  const heartbeatMs = options.watchHeartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  const runWatchCycle = async (): Promise<WatchCheckResult> => {
    let rawSettings: Record<string, string>;
    try {
      rawSettings = await options.readSettings();
    } catch {
      const result = emptyCheck('all');
      result.ok = false;
      result.reason = 'Could not read the extension settings.';
      return result;
    }
    const watch: WatchConfig = parseWatchConfig(rawSettings);
    const result = emptyCheck(watch.scope);
    if (watch.scope === 'off') {
      result.reason = 'off';
      return result;
    }

    const host = normalizeHost(rawSettings.host ?? SETTINGS_DEFAULTS.hostDefault);
    const token = (rawSettings.token ?? '').trim();
    if (!host || !token) {
      result.ok = false;
      result.reason = 'not-configured';
      return result;
    }
    result.ran = true;
    const configuredHostname = hostnameOf(host);

    let directories: string[];
    try {
      directories = await getWatchDirectories(watch.scope);
    } catch (error) {
      result.ok = false;
      result.errors.push(
        `Could not list watched projects: ${error instanceof Error ? error.message : String(error)}`,
      );
      return result;
    }

    const projects = new Map<string, { project: string; directory: string }>();
    for (const directory of directories.slice(0, WATCH_MAX_DIRECTORIES)) {
      let resolved: ProjectResolution;
      try {
        resolved = await resolveProject(directory, configuredHostname);
      } catch {
        continue;
      }
      if (!resolved.ok) continue;
      if (resolved.host !== configuredHostname) continue;
      const key = projectKey(host, resolved.project);
      if (!projects.has(key)) projects.set(key, { project: resolved.project, directory });
    }
    result.watched = projects.size;
    if (projects.size === 0) return result;

    type ProjectFetch =
      | { key: string; project: string; ok: true; mrs: MergeRequest[] }
      | { key: string; project: string; ok: false; message: string };
    const entries = [...projects.entries()].map(([key, value]) => ({ key, project: value.project }));
    const fetched: ProjectFetch[] = new Array(entries.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor++;
        if (index >= entries.length) break;
        const entry = entries[index]!;
        try {
          // shortcut: watch polls the 20 newest open MRs per project; paginate if a project can open more per interval.
          const listed = await listMergeRequests({
            fetchImpl,
            host,
            token,
            project: entry.project,
            perPage: WATCH_PER_PAGE,
            timeoutMs,
            orderBy: 'created_at',
            sort: 'desc',
          });
          fetched[index] = listed.ok
            ? { key: entry.key, project: entry.project, ok: true, mrs: listed.mrs }
            : { key: entry.key, project: entry.project, ok: false, message: listed.message };
        } catch (error) {
          fetched[index] = {
            key: entry.key,
            project: entry.project,
            ok: false,
            message: error instanceof Error ? error.message : 'Could not list merge requests.',
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(WATCH_CONCURRENCY, entries.length) }, worker));

    let state;
    try {
      state = await stateStore.load();
    } catch (error) {
      result.errors.push(
        `Could not read watch state: ${error instanceof Error ? error.message : String(error)}`,
      );
      state = emptyWatchState();
    }

    let stateChanged = false;
    let baselined = 0;
    const newGroups: Array<{ project: string; mrs: MergeRequest[] }> = [];
    for (const item of fetched) {
      if (!item.ok) {
        result.errors.push(`${item.project}: ${item.message}`);
        continue;
      }
      const mrs = item.mrs.slice().sort((a, b) => a.iid - b.iid);
      const currentMax = mrs.reduce((max, mr) => Math.max(max, mr.iid), 0);
      const existing = state.projects[item.key];
      if (!existing) {
        state.projects[item.key] = { lastIid: currentMax, project: item.project };
        stateChanged = true;
        baselined += 1;
        continue;
      }
      const newOnes = mrs.filter((mr) => mr.iid > existing.lastIid);
      if (currentMax > existing.lastIid) {
        existing.lastIid = currentMax;
        existing.project = item.project;
        stateChanged = true;
      }
      if (newOnes.length > 0) newGroups.push({ project: item.project, mrs: newOnes });
    }
    result.baselined = baselined;
    newGroups.sort((a, b) => a.project.localeCompare(b.project));
    result.newMergeRequests = newGroups.flatMap((group) =>
      group.mrs.map((mr) => ({
        project: group.project,
        iid: mr.iid,
        title: mr.title,
        web_url: mr.web_url,
      })),
    );

    if (stateChanged) {
      try {
        await stateStore.save(state);
      } catch (error) {
        result.errors.push(
          `Could not save watch state: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (newGroups.length > 0) {
      const messages = buildNotifications(newGroups);
      for (const message of messages) {
        const delivery: NotificationDelivery = { ...message, delivered: null };
        if (!options.notify) {
          delivery.reason = 'notify-unavailable';
          result.notifications.push(delivery);
          continue;
        }
        try {
          const answer = await options.notify({ ...message, showWhenFocused: true });
          if (answer && typeof answer === 'object') {
            const record = answer as { delivered?: unknown; reason?: unknown };
            if (typeof record.delivered === 'boolean') delivery.delivered = record.delivered;
            if (typeof record.reason === 'string') delivery.reason = record.reason;
          }
        } catch (error) {
          delivery.delivered = false;
          delivery.reason = error instanceof Error ? error.message : String(error);
        }
        result.notifications.push(delivery);
      }
    }

    result.ok = result.errors.length === 0;
    return result;
  };

  const checkWatch = (): Promise<WatchCheckResult> => {
    if (pollPromise) return pollPromise;
    lastPollAt = now();
    pollPromise = runWatchCycle().finally(() => {
      pollPromise = null;
    });
    return pollPromise;
  };

  const scheduleHeartbeat = (): void => {
    if (!watching) return;
    heartbeatTimer = setTimeout(() => {
      void heartbeat();
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  };

  const heartbeat = async (): Promise<void> => {
    if (!watching) return;
    try {
      const raw = await options.readSettings();
      const config = parseWatchConfig(raw);
      if (config.scope !== 'off' && (lastPollAt === 0 || now() - lastPollAt >= config.intervalMs)) {
        await checkWatch();
      }
    } catch (error) {
      logger(`gitlab-mr watch heartbeat: ${errorTag(error)}`);
    } finally {
      scheduleHeartbeat();
    }
  };

  const startWatching = (): void => {
    if (watching) return;
    watching = true;
    lastPollAt = 0;
    void heartbeat();
  };

  const stopWatching = (): void => {
    watching = false;
    if (heartbeatTimer) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const directoryFrom = (req: IncomingMessage, url: URL): string | null => {
    const headerDirectory = req.headers['x-openchamber-directory'];
    const directory =
      url.searchParams.get('directory')?.trim() ||
      (typeof headerDirectory === 'string' ? headerDirectory.trim() : '');
    if (directory) observedDirectories.add(directory);
    return directory || null;
  };

  const route = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!bearerMatches(req.headers.authorization, options.token)) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/health') {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'method-not-allowed' });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/check') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'method-not-allowed' });
        return;
      }
      json(res, 200, await checkWatch());
      return;
    }

    if (url.pathname === '/settings') {
      if (req.method === 'GET') {
        try {
          const raw = await options.readSettings();
          json(res, 200, {
            ok: true,
            settings: publicSettings(raw),
            tokenConfigured: Boolean((raw.token ?? '').trim()),
          });
        } catch {
          json(res, 500, { ok: false, message: 'Could not read the extension settings.' });
        }
        return;
      }
      if (req.method === 'POST') {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          json(res, 400, { ok: false, message: 'Invalid request.' });
          return;
        }
        if (!body || typeof body !== 'object') {
          json(res, 400, { ok: false, message: 'Invalid setting.' });
          return;
        }
        const record = body as { id?: unknown; value?: unknown; secret?: unknown };
        const id = typeof record.id === 'string' ? record.id.trim() : '';
        const value = typeof record.value === 'string' ? record.value.trim() : '';
        if (!id || !value || value.length > 2000 || !(ALLOWED_SETTING_IDS as readonly string[]).includes(id)) {
          json(res, 400, { ok: false, message: 'Invalid setting.' });
          return;
        }
        const secret = id === 'token' ? true : record.secret === true;
        const panelOrigin = normalizePanelOrigin(
          (record as { origin?: unknown }).origin,
        );
        try {
          const result = await writeHostSetting(
            { id, value, secret },
            panelOrigin ?? undefined,
          );
          const settings = publicSettings(result.settings ?? {});
          json(res, 200, {
            ok: true,
            settings,
            ...(Array.isArray(result.secretsSet)
              ? { secretsSet: result.secretsSet.filter((item): item is string => typeof item === 'string') }
              : {}),
          });
        } catch (error) {
          json(res, 502, { ok: false, message: safeSettingSaveError(error) });
        }
        return;
      }
      json(res, 405, { error: 'method-not-allowed' });
      return;
    }

    if (url.pathname === '/mrs') {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'method-not-allowed' });
        return;
      }
      json(res, 200, await buildPanel(directoryFrom(req, url)));
      return;
    }

    if (url.pathname !== '/status') {
      json(res, 404, { error: 'not-found' });
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, await buildView(directoryFrom(req, url)));
      return;
    }

    if (req.method === 'POST') {
      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        json(res, 400, { message: 'Invalid request.' });
        return;
      }
      const id = body && typeof body === 'object' ? (body as { id?: unknown }).id : undefined;
      if (id === 'refresh') {
        cache.clear();
        json(res, 200, { ok: true });
        return;
      }
      json(res, 400, { message: 'Unknown action.' });
      return;
    }

    json(res, 405, { error: 'method-not-allowed' });
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    void route(req, res).catch((error: unknown) => {
      // Never log raw error messages or settings; keep only the error kind.
      logger(`gitlab-mr service error: ${errorTag(error)}`);
      if (!res.headersSent) {
        json(res, 500, { error: 'internal' });
      } else {
        res.end();
      }
    });
  };

  return {
    handle,
    clearCache: () => cache.clear(),
    checkWatch,
    startWatching,
    stopWatching,
  };
}
