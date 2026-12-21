import type { IncomingMessage, ServerResponse } from 'node:http';
import { listMergeRequests, type MergeRequestsResult } from './gitlab.ts';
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

  const buildView = async (directory: string | null): Promise<unknown> => {
    let settings: { host: string | null; token: string };
    try {
      settings = await getSettings();
    } catch {
      return buildStatusView({ kind: 'error', message: 'Não foi possível ler as configurações da extensão.', tone: 'error' });
    }

    if (!settings.host) {
      return buildStatusView({
        kind: 'config',
        message: 'Host inválido. Use um hostname HTTPS, como gitlab.com ou gitlab.wefor.com.br.',
      });
    }
    if (!settings.token) {
      return buildStatusView({
        kind: 'config',
        message: `Configure o host (${hostnameOf(settings.host)}) e o token em Settings → Extensions → GitLab MRs.`,
      });
    }
    if (!directory) {
      return buildStatusView({ kind: 'error', message: 'Sem projeto aberto.', tone: 'warning' });
    }

    const configuredHostname = hostnameOf(settings.host);
    let project: ProjectResolution;
    try {
      project = await resolveProject(directory, configuredHostname);
    } catch {
      return buildStatusView({ kind: 'error', message: 'Não foi possível ler o remoto Git do projeto.', tone: 'warning' });
    }

    if (!project.ok) {
      const message =
        project.reason === 'not-a-repo'
          ? 'Este projeto não é um repositório Git.'
          : project.reason === 'no-remote'
            ? 'Nenhum remote Git encontrado neste projeto.'
            : 'Sem projeto aberto.';
      return buildStatusView({ kind: 'error', message, tone: 'warning' });
    }

    if (project.host !== configuredHostname) {
      return buildStatusView({
        kind: 'config',
        message: `O remote aponta para ${project.host}, mas o host configurado é ${configuredHostname}. Ajuste o host em Settings → Extensions.`,
      });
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
      return buildStatusView({
        kind: 'error',
        message: result.message,
        tone: result.kind === 'invalid-response' || result.kind === 'server' ? 'error' : 'warning',
      });
    }

    return buildStatusView({
      kind: 'ok',
      project: project.project,
      mrs: result.mrs,
      total: result.total,
    });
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

    if (url.pathname !== '/status') {
      json(res, 404, { error: 'not-found' });
      return;
    }

    if (req.method === 'GET') {
      const headerDirectory = req.headers['x-openchamber-directory'];
      const directory =
        url.searchParams.get('directory')?.trim() ||
        (typeof headerDirectory === 'string' ? headerDirectory.trim() : '');
      const view = await buildView(directory || null);
      json(res, 200, view);
      return;
    }

    if (req.method === 'POST') {
      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        json(res, 400, { message: 'Requisição inválida.' });
        return;
      }
      const id = body && typeof body === 'object' ? (body as { id?: unknown }).id : undefined;
      if (id === 'refresh') {
        cache.clear();
        json(res, 200, { ok: true });
        return;
      }
      json(res, 400, { message: 'Ação desconhecida.' });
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
