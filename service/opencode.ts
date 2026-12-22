import { resolve } from "node:path";

export type OpenCodeEnv = Record<string, string | undefined>;

export type OpenCodeSessionInfo = {
  id: string;
  directory: string;
  updatedAt: number | null;
  archived: boolean;
};

const MAX_SESSION_PAGES = 500;
const MAX_ACTIVE_SESSIONS = 50;
const DETAIL_CONCURRENCY = 4;

function looksLikeDirectory(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("\\\\")
  );
}

function normalizeDirectory(value: string): string {
  return resolve(value.trim());
}

function dedupeDirectories(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = normalizeDirectory(value);
    const key =
      process.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** Extract project/session directories from OpenCode's `/api/project` payload (or generic path-bearing objects). */
export function extractOpenCodeDirectories(payload: unknown): string[] {
  const found: string[] = [];
  const visited = new Set<object>();

  const visit = (value: unknown, depth: number): void => {
    if (value == null || depth > 6) return;
    if (typeof value === "string") {
      if (looksLikeDirectory(value)) found.push(value);
      return;
    }
    if (typeof value !== "object") return;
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

function directoryFromRecord(record: Record<string, unknown>): string | null {
  const location = record.location;
  if (
    isRecord(location) &&
    typeof location.directory === "string" &&
    looksLikeDirectory(location.directory)
  ) {
    return location.directory;
  }
  for (const key of [
    "directory",
    "worktree",
    "path",
    "root",
    "cwd",
    "projectDir",
  ]) {
    const candidate = record[key];
    if (typeof candidate === "string" && looksLikeDirectory(candidate))
      return candidate;
  }
  return null;
}

function timestampValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 100_000_000_000
      ? Math.round(value * 1000)
      : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function updatedFromRecord(record: Record<string, unknown>): number | null {
  const time = record.time;
  if (isRecord(time)) {
    for (const key of [
      "updated",
      "updatedAt",
      "updated_at",
      "lastActivity",
      "viewed",
      "created",
    ]) {
      const value = timestampValue(time[key]);
      if (value != null) return value;
    }
  }
  for (const key of [
    "updated",
    "updatedAt",
    "updated_at",
    "lastUsedAt",
    "time",
  ]) {
    if (key === "time" && isRecord(record.time)) continue;
    const value = timestampValue(record[key]);
    if (value != null) return value;
  }
  return null;
}

function archivedFromRecord(record: Record<string, unknown>): boolean {
  if (record.archived === true) return true;
  const time = record.time;
  if (isRecord(time)) {
    const archived = timestampValue(time.archived);
    if (archived != null) return true;
  }
  return false;
}

function sessionRecords(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  for (const key of ["data", "sessions", "items", "result"]) {
    const inner = payload[key];
    if (Array.isArray(inner)) return inner.filter(isRecord);
    if (isRecord(inner)) {
      const nested = sessionRecords(inner);
      if (nested.length > 0) return nested;
    }
  }
  return directoryFromRecord(payload) ? [payload] : [];
}

/** Parse session records from `/api/session` (array or `{ data: [...] }`). */
export function parseOpenCodeSessions(payload: unknown): OpenCodeSessionInfo[] {
  const out: OpenCodeSessionInfo[] = [];
  for (const record of sessionRecords(payload)) {
    const directory = directoryFromRecord(record);
    if (!directory) continue;
    const id = typeof record.id === "string" ? record.id : "";
    out.push({
      id,
      directory: normalizeDirectory(directory),
      updatedAt: updatedFromRecord(record),
      archived: archivedFromRecord(record),
    });
  }
  return out;
}

/** Extract running session ids from `/api/session/active` (map of id -> state, or list). */
export function extractActiveSessionIds(payload: unknown): string[] {
  if (Array.isArray(payload)) {
    const ids: string[] = [];
    for (const item of payload) {
      if (typeof item === "string" && item.trim()) ids.push(item.trim());
      else if (isRecord(item) && typeof item.id === "string") {
        if (typeof item.type === "string" && item.type !== "running") continue;
        ids.push(item.id);
      }
    }
    return [...new Set(ids)];
  }
  if (!isRecord(payload)) return [];
  const data = payload.data ?? payload;
  if (Array.isArray(data)) return extractActiveSessionIds(data);
  if (!isRecord(data)) return [];
  if (typeof data.id === "string") return [data.id];
  if (
    typeof data.sessionID === "string" &&
    typeof data.type === "string" &&
    data.type !== "running"
  )
    return [];
  const ids: string[] = [];
  for (const [id, value] of Object.entries(data)) {
    if (!id) continue;
    if (
      isRecord(value) &&
      typeof value.type === "string" &&
      value.type !== "running"
    )
      continue;
    ids.push(id);
  }
  return [...new Set(ids)];
}

async function openCodeJson(
  route: string,
  env: OpenCodeEnv,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const base = env.OPENCHAMBER_OPENCODE_URL?.trim();
  const token = env.OPENCHAMBER_SERVICE_TOKEN ?? "";
  if (!base || !token) {
    throw new Error("OpenCode access unavailable in this service environment.");
  }
  const response = await fetchImpl(`${base.replace(/\/+$/, "")}${route}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`OpenCode answered HTTP ${response.status} for ${route}.`);
  }
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`OpenCode returned invalid JSON for ${route}.`);
  }
}

/** Registered projects from `/api/project`. */
export async function readOpenCodeProjectDirectories(
  env: OpenCodeEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  return extractOpenCodeDirectories(
    await openCodeJson("/api/project", env, fetchImpl),
  );
}

/** Directories of sessions running right now (`/api/session/active` + per-session details). */
export async function readOpenCodeActiveDirectories(
  env: OpenCodeEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const activePayload = await openCodeJson(
    "/api/session/active",
    env,
    fetchImpl,
  );
  const ids = extractActiveSessionIds(activePayload).slice(
    0,
    MAX_ACTIVE_SESSIONS,
  );
  if (ids.length === 0) return [];

  const found: Array<{ directory: string; updatedAt: number | null }> = [];
  let cursor = 0;
  let failures = 0;
  let lastError: unknown = null;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor++;
      const id = ids[index];
      if (!id) break;
      try {
        const detail = await openCodeJson(
          `/api/session/${encodeURIComponent(id)}`,
          env,
          fetchImpl,
        );
        const sessions = parseOpenCodeSessions(detail);
        const session = sessions[0];
        if (session)
          found.push({
            directory: session.directory,
            updatedAt: session.updatedAt,
          });
      } catch (error) {
        failures += 1;
        lastError = error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DETAIL_CONCURRENCY, ids.length) }, worker),
  );
  if (failures === ids.length && lastError) throw lastError;
  found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return dedupeDirectories(found.map((item) => item.directory));
}

/** Directories with sessions updated since `nowMs - windowMs`, most recent first. */
export async function readOpenCodeRecentDirectories(
  env: OpenCodeEnv,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
  windowMs: number = 24 * 60 * 60 * 1000,
): Promise<string[]> {
  // shortcut: recent sessions reads the newest 500 sessions; paginate if recent activity spans more.
  const payload = await openCodeJson(
    `/api/session?limit=${MAX_SESSION_PAGES}`,
    env,
    fetchImpl,
  );
  const cutoff = nowMs - windowMs;
  const latest = new Map<string, { directory: string; updatedAt: number }>();
  for (const session of parseOpenCodeSessions(payload)) {
    if (session.archived || session.updatedAt == null) continue;
    if (session.updatedAt < cutoff) continue;
    const key =
      process.platform === "win32"
        ? session.directory.toLowerCase()
        : session.directory;
    const existing = latest.get(key);
    if (!existing || session.updatedAt > existing.updatedAt) {
      latest.set(key, {
        directory: session.directory,
        updatedAt: session.updatedAt,
      });
    }
  }
  return [...latest.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((item) => item.directory)
    .filter((value, index, all) => all.indexOf(value) === index);
}
