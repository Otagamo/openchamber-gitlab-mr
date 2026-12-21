import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

/** A parsed git remote: hostname (no port, lower-case) and project path. */
export type ParsedRemote = {
  host: string;
  path: string;
};

export type ProjectResolution =
  | { ok: true; host: string; project: string; remote: string }
  | { ok: false; reason: 'no-project' | 'not-a-repo' | 'no-remote' };

export type GitFs = {
  stat: (path: string) => Promise<{ isDirectory: () => boolean; isFile: () => boolean }>;
  readFile: (path: string) => Promise<string>;
};

const defaultFs: GitFs = {
  stat: (path) => stat(path),
  readFile: (path) => readFile(path, 'utf8'),
};

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Strip a trailing slash and at most one trailing `.git`; keep every segment. */
export function cleanProjectPath(path: string): string {
  let cleaned = path.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (cleaned.toLowerCase().endsWith('.git')) cleaned = cleaned.slice(0, -4);
  return cleaned.replace(/\/+$/, '');
}

/**
 * Parse a git remote URL into hostname + project path. Handles scp-like
 * (`git@host:group/proj.git`), URL forms (`ssh://`, `https://`, `git://`,
 * including userinfo and ports), subgroups and one trailing `.git`.
 */
export function parseRemoteUrl(remote: string): ParsedRemote | null {
  const raw = remote.trim();
  if (!raw) return null;

  let host = '';
  let rawPath = '';

  if (raw.includes('://')) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!url.hostname) return null;
    host = url.hostname.toLowerCase();
    rawPath = safeDecode(url.pathname);
  } else {
    const colon = raw.indexOf(':');
    if (colon < 0) return null;
    const authority = raw.slice(0, colon).replace(/^[^@]*@/, '');
    if (!authority) return null;
    host = authority.toLowerCase();
    rawPath = raw.slice(colon + 1).replace(/^\/+/, '');
  }

  const path = cleanProjectPath(rawPath);
  if (!host || !path) return null;
  return { host, path };
}

type RemoteEntry = { name: string; url: string };

/** All `[remote "…"]` sections' `url`s, in file order. */
export function parseRemotes(gitConfig: string): RemoteEntry[] {
  const remotes: RemoteEntry[] = [];
  let current: string | null = null;
  const text = gitConfig.replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[remote\s+"([^"]+)"\]\s*$/.exec(line);
    if (section) {
      current = section[1] ?? null;
      continue;
    }
    if (/^\s*\[/.test(line)) {
      current = null;
      continue;
    }
    if (current == null) continue;
    const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    if (url && url[1]) remotes.push({ name: current, url: url[1] });
  }
  return remotes;
}

/**
 * Pick a remote for the configured host first (e.g. a repo with GitHub
 * `origin` plus a GitLab remote), then `origin`, `upstream`, and the first one
 * that parses. Without `preferredHost` the original order wins.
 */
export function pickRemote(
  gitConfig: string,
  preferredHost?: string,
): { remote: ParsedRemote; name: string } | null {
  const parsed = parseRemotes(gitConfig).flatMap((entry) => {
    const remote = parseRemoteUrl(entry.url);
    return remote ? [{ name: entry.name, remote }] : [];
  });
  if (parsed.length === 0) return null;

  const host = preferredHost?.trim().toLowerCase();
  const matching = host ? parsed.filter((entry) => entry.remote.host === host) : [];
  const pool = matching.length > 0 ? matching : parsed;
  const preferred = ['origin', 'upstream'];
  for (const name of preferred) {
    const found = pool.find((entry) => entry.name === name);
    if (found) return found;
  }
  return pool[0] ?? null;
}

/** Parse `gitdir: <path>` from a linked-worktree `.git` file. */
export function parseGitDir(gitFile: string): string | null {
  const match = /^\s*gitdir:\s*(.+?)\s*$/m.exec(gitFile.replace(/^\uFEFF/, ''));
  return match?.[1] ?? null;
}

async function readConfigFromGitDir(
  gitdir: string,
  directory: string,
  fs: GitFs,
): Promise<string | null> {
  const resolvedGitDir = isAbsolute(gitdir) ? gitdir : resolve(directory, gitdir);
  const candidates = [
    join(resolvedGitDir, 'config'),
    resolve(resolvedGitDir, '..', '..', 'config'),
  ];
  for (const candidate of candidates) {
    try {
      return await fs.readFile(candidate);
    } catch {
      // Try the next layout (linked worktree vs. submodule/module gitdir).
    }
  }
  return null;
}

async function readGitConfig(directory: string, fs: GitFs): Promise<string | null> {
  const dotGit = join(directory, '.git');
  let info: { isDirectory: () => boolean; isFile: () => boolean };
  try {
    info = await fs.stat(dotGit);
  } catch {
    return null;
  }

  if (info.isDirectory()) {
    try {
      return await fs.readFile(join(dotGit, 'config'));
    } catch {
      return null;
    }
  }

  if (info.isFile()) {
    let content: string;
    try {
      content = await fs.readFile(dotGit);
    } catch {
      return null;
    }
    const gitdir = parseGitDir(content);
    if (!gitdir) return null;
    return readConfigFromGitDir(gitdir, directory, fs);
  }

  return null;
}

/** Resolve the GitLab remote (`origin`/`upstream`/first) of a project directory. */
export async function resolveGitProject(
  directory: string | null | undefined,
  fs: GitFs = defaultFs,
  preferredHost?: string,
): Promise<ProjectResolution> {
  const dir = directory?.trim();
  if (!dir) return { ok: false, reason: 'no-project' };

  const gitConfig = await readGitConfig(dir, fs);
  if (gitConfig == null) return { ok: false, reason: 'not-a-repo' };

  const picked = pickRemote(gitConfig, preferredHost);
  if (!picked) return { ok: false, reason: 'no-remote' };

  return {
    ok: true,
    host: picked.remote.host,
    project: picked.remote.path,
    remote: picked.name,
  };
}
