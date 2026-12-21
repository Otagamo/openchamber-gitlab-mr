import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  listMergeRequests,
  type MergeRequest,
  type MergeRequestsResult,
} from './gitlab.ts';
import { resolveGitProject, type ProjectResolution } from './git-remote.ts';
import { buildStatusView } from './status-view.ts';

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
};

type CacheEntry = { at: number; result: MergeRequestsResult };

type Gathered =
  | { kind: 'config'; message: string }
  | { kind: 'error'; message: string; tone: 'warning' | 'error' }
  | { kind: 'ok'; project: string; mrs: MergeRequest[]; total: number | null };

export type PanelMergeRequests =
  | { ok: true; project: string; mrs: MergeRequest[]; total: number | null }
  | { ok: false; message: string; kind: 'config' | 'error' };

const SETTINGS_DEFAULTS = { hostDefault: 'gitlab.com' };
const BODY_MAX_BYTES = 16_384;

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

  const directoryFrom = (req: IncomingMessage, url: URL): string | null => {
    const headerDirectory = req.headers['x-openchamber-directory'];
    const directory =
      url.searchParams.get('directory')?.trim() ||
      (typeof headerDirectory === 'string' ? headerDirectory.trim() : '');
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

  return { handle, clearCache: () => cache.clear() };
}
