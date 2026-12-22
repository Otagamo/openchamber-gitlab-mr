import { connectHost, HostRequestError } from '@openchamber/sdk';
import { applyHostReady, mountBanner, type BannerHandle, type BannerTone } from '@openchamber/sdk/ui';
import { directoryKey, pickSessionTarget, type SessionTarget } from './session-target.ts';

type MrItem = {
  iid: number;
  title: string;
  web_url: string;
  source_branch: string;
  target_branch: string;
  draft: boolean;
  author: string;
  updated_at: string;
};

type Scope = 'current' | 'running' | 'recent' | 'all';

type ProjectGroup = {
  project: string;
  mrs: MrItem[];
  total: number | null;
  directories?: string[];
};

type MrResponse =
  | {
      ok: true;
      scope: Scope;
      projects: ProjectGroup[];
      checked: number;
      total: number;
      warnings: string[];
    }
  | { ok: false; message: string; kind: 'config' | 'error' };

const host = connectHost();
const root = document.querySelector('#root') as HTMLElement;

let mounted = false;
let directory: string | null | undefined = undefined;
let locale = 'en';
let currentSessionId: string | null = null;
let loadSeq = 0;
let hasRendered = false;
let inFlight = false;

let countBadge: HTMLSpanElement;
let refreshButton: HTMLButtonElement;
let projectRow: HTMLDivElement;
let projectLabel: HTMLSpanElement;
let notice: HTMLDivElement;
let warningRoot: HTMLDivElement;
let emptyRoot: HTMLDivElement;
let skeletonRoot: HTMLDivElement;
let listRoot: HTMLDivElement;
let moreNote: HTMLDivElement;
let banner: BannerHandle | null = null;

const REFRESH_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/></svg>';
const REPO_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5a1 1 0 0 1 1-1h4.586a1 1 0 0 1 .707.293L12 6h7a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5Z"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const SETTINGS_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.84 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.67 0-1.25.4-1.51 1Z"/></svg>';

function div(className: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  return node;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function clearBanner(): void {
  banner?.dispose();
  banner = null;
  notice.replaceChildren();
}

function clearWarnings(): void {
  if (!warningRoot) return;
  warningRoot.replaceChildren();
  warningRoot.hidden = true;
}

function renderWarnings(warnings: string[]): void {
  clearWarnings();
  if (warnings.length === 0) return;
  for (const warning of warnings) {
    warningRoot.append(el('div', 'warning-item', warning));
  }
  warningRoot.hidden = false;
}

function scopeLabel(scope: Scope): string {
  if (scope === 'running') return 'running sessions';
  if (scope === 'recent') return 'recent sessions';
  if (scope === 'all') return 'all projects';
  return 'current project';
}

function hideContent(): void {
  emptyRoot.hidden = true;
  skeletonRoot.hidden = true;
  listRoot.hidden = true;
  moreNote.hidden = true;
}

function showBanner(tone: BannerTone, heading: string, body: string): void {
  hideContent();
  clearBanner();
  banner = mountBanner(notice, { tone, title: heading, body });
}

function showEmpty(title: string, body: string): void {
  clearBanner();
  hideContent();
  const wrap = div('empty');
  const icon = div('empty-icon');
  icon.innerHTML = CHECK_ICON;
  wrap.append(icon, el('div', 'empty-title', title), el('div', 'empty-body', body));
  emptyRoot.replaceChildren(wrap);
  emptyRoot.hidden = false;
}

function setBadge(count: number | null): void {
  countBadge.hidden = count == null || count <= 0;
  if (count != null && count > 0) countBadge.textContent = String(Math.min(999, count));
  void host.setBadge(count != null && count > 0 ? Math.min(999, count) : null).catch(() => {});
}

function setRefreshing(loading: boolean): void {
  refreshButton.classList.toggle('loading', loading);
  refreshButton.disabled = loading;
}

function relativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

function fullDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
    : '';
}

function toast(kind: 'info' | 'success' | 'error', message: string): void {
  void host.toast({ kind, message }).catch(() => {});
}

function appBaseUrl(): string | null {
  const candidates: string[] = [window.location.origin];
  if (window.location.ancestorOrigins) {
    for (const origin of window.location.ancestorOrigins) candidates.push(origin);
  }
  if (document.referrer) {
    try {
      candidates.push(new URL(document.referrer).origin);
    } catch {
      // Ignore invalid referrers.
    }
  }
  for (const candidate of candidates) {
    if (!candidate || candidate === 'null') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

async function openExtensionSettings(): Promise<void> {
  const origin = appBaseUrl();
  if (!origin) {
    toast('error', 'Could not open settings: app address unavailable.');
    return;
  }
  const url = new URL('/', origin);
  url.searchParams.set('settings', 'extensions');
  if (currentSessionId) url.searchParams.set('session', currentSessionId);
  try {
    await host.openUrl(url.toString());
  } catch (error) {
    const message =
      error instanceof HostRequestError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    toast('error', `Could not open settings: ${message}`);
  }
}

function actionButton(
  label: string,
  onClick: () => Promise<void>,
  okMessage: string,
  primary = false,
): HTMLButtonElement {
  const button = el('button', primary ? 'act-btn primary' : 'act-btn', label);
  button.type = 'button';
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    void (async () => {
      try {
        await onClick();
        toast('success', okMessage);
      } catch (error) {
        const message =
          error instanceof HostRequestError
            ? `${error.code}: ${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        toast('error', `Action failed: ${message}`);
      }
    })();
  });
  return button;
}

function buildCard(mr: MrItem, project: string, session: SessionTarget | null = null): HTMLElement {
  const card = div('mr-card');
  card.dataset.draft = mr.draft ? 'true' : 'false';

  const openButton = el('button', 'mr-open');
  openButton.type = 'button';
  openButton.title = 'Browse in GitLab';
  openButton.setAttribute('aria-label', `Browse merge request !${mr.iid} in GitLab: ${mr.title}`);
  openButton.addEventListener('click', () => {
    void host.openUrl(mr.web_url);
  });

  const top = div('mr-top');
  top.append(el('span', 'state-dot'), el('span', 'iid', `!${mr.iid}`));
  if (mr.draft) top.append(el('span', 'draft-badge', 'Draft'));

  const branches = el('span', 'branches');
  branches.title = `${mr.source_branch} → ${mr.target_branch}`;
  branches.append(
    el('span', undefined, mr.source_branch),
    el('span', 'arrow', '→'),
    el('span', undefined, mr.target_branch),
  );
  const time = el('span', 'time', relativeTime(mr.updated_at));
  time.title = fullDate(mr.updated_at);
  top.append(branches, time);

  const title = el('div', 'mr-title', mr.title);
  const meta = div('mr-meta');
  const authorLabel = mr.author ? `@${mr.author}` : 'unknown author';
  const avatar = el('span', 'avatar', (mr.author || '?').slice(0, 1).toUpperCase());
  avatar.setAttribute('aria-hidden', 'true');
  meta.append(avatar, el('span', 'author', authorLabel));
  openButton.append(top, title, meta);

  const actions = div('mr-actions');
  const reviewPrompt = `Preview merge request !${mr.iid}: ${mr.title}\n${mr.web_url}\nBranches: ${mr.source_branch} → ${mr.target_branch}`;
  if (session) {
    const sessionButton = actionButton(
      'Session',
      () => host.openSession(session.id),
      'Session opened',
    );
    sessionButton.title = session.active
      ? `Open active session: ${session.title}`
      : `Open latest session: ${session.title}`;
    actions.append(sessionButton);
  }
  const browseButton = actionButton(
    'Browse',
    () => host.openUrl(mr.web_url),
    'Opened in GitLab',
  );
  browseButton.title = 'Browse merge request in GitLab';
  actions.append(
    browseButton,
    actionButton(
      'Ask agent',
      () => host.compose({ text: reviewPrompt, mode: 'append' }),
      'Prompt added to chat',
      true,
    ),
    actionButton(
      'Attach',
      () =>
        host.attach({
          providerId: 'gitlab-mr',
          id: `!${mr.iid}`,
          title: `${mr.title} (!${mr.iid})`,
          url: mr.web_url,
          kind: 'pull',
          ...(mr.author ? { author: mr.author } : {}),
          branches: { head: mr.source_branch, base: mr.target_branch },
          text: `GitLab merge request !${mr.iid} in ${project}: ${mr.title}`,
        }),
      'Attached to chat',
    ),
    actionButton('Copy link', () => host.writeClipboard(mr.web_url), 'MR link copied'),
  );

  card.append(openButton, actions);
  return card;
}

async function resolveSessionTargets(groups: ProjectGroup[]): Promise<Map<string, SessionTarget>> {
  const targets = new Map<string, SessionTarget>();
  const wanted = groups.filter((group) => group.mrs.length > 0 && (group.directories?.length ?? 0) > 0);
  if (wanted.length === 0 || typeof host.listProjects !== 'function' || typeof host.listSessions !== 'function') {
    return targets;
  }
  let projects: Array<{ id: string; directory: string }> = [];
  try {
    const snapshot = await host.listProjects();
    projects = snapshot?.projects ?? [];
  } catch {
    return targets;
  }
  if (projects.length === 0) return targets;

  const projectByDir = new Map<string, string>();
  for (const project of projects) projectByDir.set(directoryKey(project.directory), project.id);
  let worktrees: Map<string, string> | null = null;
  for (const group of wanted) {
    const dirs = group.directories ?? [];
    let projectId: string | null = null;
    for (const dir of dirs) {
      const found = projectByDir.get(directoryKey(dir));
      if (found) {
        projectId = found;
        break;
      }
    }
    if (!projectId) {
      if (!worktrees) {
        worktrees = new Map();
        for (const project of projects) {
          try {
            const snapshot = await host.listWorktrees(project.id);
            for (const worktree of snapshot?.worktrees ?? []) {
              if (worktree.status === 'invalid' || worktree.status === 'missing') continue;
              const key = directoryKey(worktree.directory);
              if (!worktrees.has(key)) worktrees.set(key, project.id);
            }
          } catch {
            // A project may have no worktrees available.
          }
        }
      }
      for (const dir of dirs) {
        const found = worktrees.get(directoryKey(dir));
        if (found) {
          projectId = found;
          break;
        }
      }
    }
    if (!projectId) continue;
    try {
      const snapshot = await host.listSessions(projectId);
      const target = pickSessionTarget(snapshot?.sessions ?? []);
      if (target) targets.set(group.project, target);
    } catch {
      // Sessions capability may not be approved yet; cards simply omit the button.
    }
  }
  return targets;
}

function renderData(data: Extract<MrResponse, { ok: true }>, sessionTargets: Map<string, SessionTarget>): void {
  clearBanner();
  hideContent();
  skeletonRoot.hidden = true;
  renderWarnings(data.warnings ?? []);
  if (data.scope === 'current') {
    const group = data.projects[0];
    projectLabel.textContent = group?.project ?? '';
    projectRow.title = group?.project ?? '';
    projectRow.hidden = !group;
  } else {
    projectLabel.textContent = `${data.checked} project${data.checked === 1 ? '' : 's'} · ${scopeLabel(data.scope)}`;
    projectRow.title = projectLabel.textContent;
    projectRow.hidden = false;
  }
  setBadge(data.total);

  const groups = data.projects.filter((group) => group.mrs.length > 0);
  if (groups.length === 0) {
    const current = data.projects[0]?.project;
    const body =
      data.checked === 0
        ? `No GitLab projects matched ${scopeLabel(data.scope)}.`
        : data.scope === 'current'
          ? `Everything is up to date in ${current ?? 'this project'}.`
          : `Everything is up to date across ${data.checked} project${data.checked === 1 ? '' : 's'}.`;
    showEmpty('No open merge requests', body);
    return;
  }

  const list = div('mr-list');
  list.setAttribute('role', 'list');
  let shown = 0;
  for (const group of groups) {
    const section = div('project-group');
    if (data.scope !== 'current' || groups.length > 1) {
      const head = div('group-head');
      const icon = el('span', 'group-icon');
      icon.innerHTML = REPO_ICON;
      const name = el('span', 'group-project', group.project);
      name.title = group.project;
      head.append(icon, name, el('span', 'group-count', String(group.total ?? group.mrs.length)));
      section.append(head);
    }
    const cards = div('group-cards');
    for (const mr of group.mrs) {
      cards.append(buildCard(mr, group.project, sessionTargets.get(group.project) ?? null));
      shown += 1;
    }
    section.append(cards);
    list.append(section);
  }
  listRoot.replaceChildren(list);
  listRoot.hidden = false;

  if (data.total > shown) {
    moreNote.textContent = `+${data.total - shown} more open in GitLab`;
    moreNote.hidden = false;
  }
}

function buildUi(): void {
  const header = div('head');
  const brand = div('brand');
  const mark = el('span', 'brand-mark', '!');
  mark.setAttribute('aria-hidden', 'true');
  countBadge = el('span', 'count-pill');
  countBadge.hidden = true;
  brand.append(mark, el('div', 'title', 'GitLab MRs'), countBadge);

  const actionsGroup = div('head-actions');
  const settingsButton = el('button', 'icon-btn');
  settingsButton.type = 'button';
  settingsButton.title = 'GitLab MRs settings';
  settingsButton.setAttribute('aria-label', 'Open GitLab MRs settings');
  settingsButton.innerHTML = SETTINGS_ICON;
  settingsButton.addEventListener('click', () => {
    void openExtensionSettings();
  });
  refreshButton = el('button', 'icon-btn');
  refreshButton.type = 'button';
  refreshButton.title = 'Refresh';
  refreshButton.setAttribute('aria-label', 'Refresh merge requests');
  refreshButton.innerHTML = REFRESH_ICON;
  refreshButton.addEventListener('click', () => {
    void refresh();
  });
  actionsGroup.append(settingsButton, refreshButton);
  header.append(brand, actionsGroup);

  projectRow = div('project-row');
  projectRow.hidden = true;
  projectRow.innerHTML = REPO_ICON;
  projectLabel = el('span', 'project');
  projectRow.append(projectLabel);

  const body = div('body');
  notice = div('notice');
  warningRoot = div('warnings');
  warningRoot.hidden = true;
  emptyRoot = div('empty-host');
  skeletonRoot = div('skeleton-wrap');
  skeletonRoot.hidden = true;
  skeletonRoot.append(div('skeleton-card'), div('skeleton-card'), div('skeleton-card'));
  listRoot = div('list-host');
  listRoot.hidden = true;
  moreNote = div('more-note');
  moreNote.hidden = true;
  body.append(notice, warningRoot, emptyRoot, skeletonRoot, listRoot, moreNote);
  root.replaceChildren(header, projectRow, body);

  window.setInterval(() => {
    if (!inFlight && !document.hidden) void load();
  }, 10_000);
}

function resetForDirectory(): void {
  hasRendered = false;
  clearBanner();
  clearWarnings();
  hideContent();
  projectRow.hidden = true;
  projectLabel.textContent = '';
  setBadge(null);
}

async function refresh(): Promise<void> {
  try {
    await host.serviceRequest({
      method: 'POST',
      path: '/status',
      ...(directory ? { query: { directory } } : {}),
      body: JSON.stringify({ id: 'refresh' }),
    });
  } catch {
    // The following read reports an unavailable service.
  }
  await load();
}

async function load(): Promise<void> {
  const current = ++loadSeq;
  clearBanner();
  inFlight = true;
  if (hasRendered) {
    setRefreshing(true);
  } else {
    hideContent();
    skeletonRoot.hidden = false;
  }

  try {
    const result = await host.serviceRequest({
      method: 'GET',
      path: '/mrs',
      query: directory ? { directory, locale } : { locale },
    });
    if (current !== loadSeq) return;
    if (result.status !== 200 || typeof result.body !== 'string') {
      throw new Error(`The service answered HTTP ${result.status}.`);
    }
    const data = JSON.parse(result.body) as MrResponse;
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
      throw new Error('Unexpected response from the service.');
    }
    if (!data.ok) {
      resetForDirectory();
      showBanner(
        data.kind === 'config' ? 'warning' : 'error',
        data.kind === 'config' ? 'Configuration needed' : 'Could not load merge requests',
        data.message,
      );
      return;
    }
    const sessionTargets = await resolveSessionTargets(data.projects ?? []);
    if (current !== loadSeq) return;
    hasRendered = true;
    renderData(data, sessionTargets);
  } catch (error) {
    if (current !== loadSeq) return;
    resetForDirectory();
    const message =
      error instanceof HostRequestError
        ? error.code === 'NO_SERVICE'
          ? "Allow this extension's local service in Settings → Extensions."
          : `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    showBanner('error', 'Could not load merge requests', message);
  } finally {
    if (current === loadSeq) {
      inFlight = false;
      setRefreshing(false);
      skeletonRoot.hidden = true;
    }
  }
}

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  if (typeof ctx.locale === 'string' && ctx.locale) locale = ctx.locale;
  currentSessionId = ctx.session?.id ?? null;
  if (!mounted) {
    mounted = true;
    buildUi();
  }
  if (ctx.directory !== directory) {
    directory = ctx.directory;
    resetForDirectory();
    void load();
  }
});
