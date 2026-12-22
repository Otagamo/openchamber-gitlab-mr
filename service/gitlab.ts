export type MergeRequest = {
  iid: number;
  title: string;
  web_url: string;
  source_branch: string;
  target_branch: string;
  draft: boolean;
  author: string;
  updated_at: string;
};

export type MergeRequestsFailureKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limit'
  | 'server'
  | 'network'
  | 'invalid-response';

export type MergeRequestsResult =
  | { ok: true; mrs: MergeRequest[]; total: number | null }
  | { ok: false; kind: MergeRequestsFailureKind; status: number | null; message: string };

export type ListMergeRequestsInput = {
  fetchImpl: typeof fetch;
  host: string;
  token: string;
  project: string;
  perPage?: number;
  timeoutMs?: number;
  orderBy?: 'updated_at' | 'created_at';
  sort?: 'asc' | 'desc';
};

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeWebUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.toString();
  } catch {
    return '';
  }
}

function sanitizeMergeRequest(raw: unknown): MergeRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const iid = typeof row.iid === 'number' && Number.isFinite(row.iid) ? row.iid : null;
  const title = cleanText(row.title, 200);
  const webUrl = safeWebUrl(row.web_url);
  if (iid == null || !title || !webUrl) return null;

  const authorRaw = row.author as Record<string, unknown> | undefined;
  const author =
    cleanText(authorRaw?.username, 80) || cleanText(authorRaw?.name, 80) || '';

  return {
    iid,
    title,
    web_url: webUrl,
    source_branch: cleanText(row.source_branch, 200),
    target_branch: cleanText(row.target_branch, 200),
    draft: row.draft === true || row.work_in_progress === true,
    author,
    updated_at: cleanText(row.updated_at, 40),
  };
}

function failure(
  kind: MergeRequestsFailureKind,
  message: string,
  status: number | null = null,
): MergeRequestsResult {
  return { ok: false, kind, status, message };
}

/** List open merge requests for a project (`:id` = URL-encoded path) via API v4. */
export async function listMergeRequests(input: ListMergeRequestsInput): Promise<MergeRequestsResult> {
  const { fetchImpl, host, token, project } = input;
  const perPage = input.perPage ?? 15;
  const timeoutMs = input.timeoutMs ?? 10_000;
  const base = `https://${host}/api/v4/projects/${encodeURIComponent(project)}/merge_requests`;
  const query = new URLSearchParams({
    state: 'opened',
    scope: 'all',
    order_by: input.orderBy ?? 'updated_at',
    sort: input.sort ?? 'desc',
    per_page: String(perPage),
  });

  let response: Response;
  try {
    response = await fetchImpl(`${base}?${query.toString()}`, {
      method: 'GET',
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return failure('network', 'Timed out while querying GitLab.');
    }
    return failure('network', 'Could not connect to GitLab.');
  }

  const status = response.status;
  if (status === 401) return failure('unauthorized', 'Invalid or expired token.', status);
  if (status === 403) {
    return failure('forbidden', 'Token lacks permission (use the read_api scope) or project access was denied.', status);
  }
  if (status === 404) {
    return failure('not-found', `Project not found or no access: ${project}.`, status);
  }
  if (status === 429) {
    return failure('rate-limit', 'GitLab rate-limited requests. Try again shortly.', status);
  }
  if (status >= 500) return failure('server', `GitLab answered HTTP ${status}.`, status);
  if (!response.ok) return failure('server', `GitLab answered HTTP ${status}.`, status);

  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    return failure('invalid-response', 'Unexpected response from GitLab.', status);
  }
  if (!Array.isArray(body)) {
    return failure('invalid-response', 'Unexpected response from GitLab.', status);
  }

  const mrs = body
    .map(sanitizeMergeRequest)
    .filter((mr): mr is MergeRequest => mr !== null);

  const totalHeader = response.headers.get('x-total');
  const total = totalHeader && /^\d+$/.test(totalHeader.trim()) ? Number(totalHeader.trim()) : null;

  return { ok: true, mrs, total };
}
