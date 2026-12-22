export type SessionCandidate = {
  id: string;
  title?: string;
  parentId?: string | null;
  archivedAt?: number | null;
  updatedAt?: number;
  activity?: string;
};

export type SessionTarget = {
  id: string;
  title: string;
  active: boolean;
};

const ACTIVE_ACTIVITIES = new Set(['running', 'retrying', 'waiting-permission', 'waiting-question']);

export function directoryKey(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  return normalized.toLowerCase();
}

/** Choose the active session of a project, falling back to its most recently updated root session. */
export function pickSessionTarget(sessions: SessionCandidate[]): SessionTarget | null {
  const open = sessions.filter((session) => !session.archivedAt);
  const roots = open.filter((session) => !session.parentId);
  const pool = roots.length > 0 ? roots : open;
  if (pool.length === 0) return null;
  const byUpdated = (a: SessionCandidate, b: SessionCandidate): number =>
    (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  const active = pool
    .filter((session) => session.activity != null && ACTIVE_ACTIVITIES.has(session.activity))
    .sort(byUpdated)[0];
  const chosen = active ?? pool.slice().sort(byUpdated)[0];
  if (!chosen) return null;
  return {
    id: chosen.id,
    title: (chosen.title ?? '').trim() || 'Session',
    active: Boolean(active),
  };
}
