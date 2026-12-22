import { resolve } from 'node:path';

export type OpenCodeEnv = Record<string, string | undefined>;

function looksLikeDirectory(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\');
}

function normalizeDirectory(value: string): string {
  return resolve(value.trim());
}

function dedupeDirectories(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = normalizeDirectory(value);
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/** Extract project/session directories from OpenCode's `/api/project` or `/api/session/active` payloads. */
export function extractOpenCodeDirectories(payload: unknown): string[] {
  const found: string[] = [];
  const visited = new Set<object>();

  const visit = (value: unknown, depth: number): void => {
    if (value == null || depth > 6) return;
    if (typeof value === 'string') {
      if (looksLikeDirectory(value)) found.push(value);
      return;
    }
    if (typeof value !== 'object') return;
    if (visited.has(value)) return;
    visited.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const record = value as Record<string, unknown>;
    for (const child of Object.values(record)) visit(child, depth + 1);
  };

  visit(payload, 0);
  return dedupeDirectories(found);
}

export async function readOpenCodeDirectories(
  scope: 'all' | 'running',
  env: OpenCodeEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const base = env.OPENCHAMBER_OPENCODE_URL?.trim();
  const token = env.OPENCHAMBER_SERVICE_TOKEN ?? '';
  if (!base || !token) {
    throw new Error('OpenCode access unavailable in this service environment.');
  }
  const route = scope === 'running' ? '/api/session/active' : '/api/project';
  const response = await fetchImpl(`${base.replace(/\/+$/, '')}${route}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`OpenCode answered HTTP ${response.status} for ${route}.`);
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`OpenCode returned invalid JSON for ${route}.`);
  }
  return extractOpenCodeDirectories(parsed);
}
