import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listMergeRequests,
  type MergeRequest,
  type MergeRequestsResult,
} from './gitlab.ts';
import { resolveGitProject, type ProjectResolution } from './git-remote.ts';
import { buildStatusView } from './status-view.ts';
import { readOpenCodeDirectories } from './opencode.ts';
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
  watchHeartbeatMs?: number;
};

type CacheEntry = { at: number; result: MergeRequestsResult };

type Gathered =
  | { kind: 'config'; message: string }
  | { kind: 'error'; message: string; tone: 'warning' | 'error' }
  | { kind: 'ok'; project: string; mrs: MergeRequest[]; total: number | null };

export type PanelMergeRequests =
  | { ok: true; project: string; mrs: MergeRequest[]; total: number | null }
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
      return await readOpenCodeDirectories(scope, env);
    } catch (error) {
      logger(`gitlab-mr watch: ${error instanceof Error ? error.message : String(error)}`);
      return [...observedDirectories];
    }
  };
  const getWatchDirectories = options.getWatchDirectories ?? defaultWatchDirectories;

  const getSettings = async (): Promise<{ host: string | null; token: string }> => {
    const settings = await options.readSettings();
    const host = normalizeHost(settings.host ?? SETTINGS_DEFAULTS.hostDefault);
    const token = (settings.token ?? '').trim();
    return { host, token };
  };

  const gather = async (directory: string | null): Promise<Gathered> => {
    let settings: { host: string | null; token: string };
    try {
      settings = await getSettings();
    } catch {
      return { kind: 'error', message: 'Could not read the extension settings.', tone: 'error' };
    }

    if (!settings.host) {
      return {
        kind: 'config',
        message: 'Invalid host. Use an HTTPS hostname, such as gitlab.com or gitlab.wefor.com.br.',
      };
    }
    if (!settings.token) {
      return {
        kind: 'config',
        message: `Configure the host (${hostnameOf(settings.host)}) and token in Settings → Extensions → GitLab MRs.`,
      };
    }
    if (!directory) {
      return { kind: 'error', message: 'No project open.', tone: 'warning' };
    }

    const configuredHostname = hostnameOf(settings.host);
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

    const key = `${settings.host}\n${project.project}`;
    const cached = cache.get(key);
    let result: MergeRequestsResult;
    if (cached && now() - cached.at < cacheTtlMs) {
      result = cached.result;
    } else {
      result = await listMergeRequests({
        fetchImpl,
        host: settings.host,
        token: settings.token,
        project: project.project,
        perPage,
        timeoutMs,
      });
      cache.set(key, { at: now(), result });
      if (cache.size > 200) cache.clear();
    }

    if (!result.ok) {
      return {
        kind: 'error',
        message: result.message,
        tone: result.kind === 'invalid-response' || result.kind === 'server' ? 'error' : 'warning',
      };
    }

    return { kind: 'ok', project: project.project, mrs: result.mrs, total: result.total };
  };

  const buildView = async (directory: string | null): Promise<unknown> => {
    const state = await gather(directory);
    if (state.kind === 'ok') {
      return buildStatusView({ kind: 'ok', project: state.project, mrs: state.mrs, total: state.total });
    }
    return buildStatusView(state);
  };

  const buildPanel = async (directory: string | null): Promise<PanelMergeRequests> => {
    const state = await gather(directory);
    if (state.kind === 'ok') {
      return { ok: true, project: state.project, mrs: state.mrs, total: state.total };
    }
    return { ok: false, message: state.message, kind: state.kind };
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
      logger(`gitlab-mr watch heartbeat: ${error instanceof Error ? error.message : String(error)}`);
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
    if (req.headers.authorization !== `Bearer ${options.token}`) {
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
      const message = error instanceof Error ? error.message : String(error);
      // Never include settings or tokens; this message is only the failure cause.
      logger(`gitlab-mr service error: ${message}`);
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
