import { connectHost, HostRequestError } from "@openchamber/sdk";
import {
  applyHostReady,
  mountBanner,
  type BannerHandle,
  type BannerTone,
} from "@openchamber/sdk/ui";
import {
  directoryKey,
  pickSessionTarget,
  type SessionTarget,
} from "./session-target.ts";
import {
  SETTINGS_SECTIONS,
  publicSettingsSnapshot,
  settingValue,
  type SettingsFieldDef,
} from "./settings-schema.ts";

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

type Scope = "current" | "running" | "recent" | "all";

type ProjectGroup = {
  project: string;
  mrs: MrItem[];
  total: number | null;
  directories?: string[];
};

type SettingsSaveResponse = {
  ok?: boolean;
  message?: string;
  settings?: Record<string, string>;
  secretsSet?: string[];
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
  | { ok: false; message: string; kind: "config" | "error" };

const host = connectHost();
const root = document.querySelector("#root") as HTMLElement;

let mounted = false;
let directory: string | null | undefined = undefined;
let locale = "en";
let loadSeq = 0;
let hasRendered = false;
let inFlight = false;
let settingsOpen = false;
let settingsSnapshot: Record<string, string> = {};
let tokenConfigured = false;

let countBadge: HTMLSpanElement;
let refreshButton: HTMLButtonElement;
let settingsButton: HTMLButtonElement;
let projectRow: HTMLDivElement;
let projectLabel: HTMLSpanElement;
let notice: HTMLDivElement;
let warningRoot: HTMLDivElement;
let emptyRoot: HTMLDivElement;
let skeletonRoot: HTMLDivElement;
let listRoot: HTMLDivElement;
let moreNote: HTMLDivElement;
let mainView: HTMLDivElement;
let settingsRoot: HTMLDivElement;
let settingsStatus: HTMLDivElement | null = null;
let banner: BannerHandle | null = null;

const REFRESH_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/></svg>';
const REPO_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5a1 1 0 0 1 1-1h4.586a1 1 0 0 1 .707.293L12 6h7a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5Z"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const SETTINGS_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.84 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.67 0-1.25.4-1.51 1Z"/></svg>';
const BACK_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>';
const SESSION_ICON =
  '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/></svg>';
const BROWSE_ICON =
  '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

function div(className: string): HTMLDivElement {
  const node = document.createElement("div");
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
    warningRoot.append(el("div", "warning-item", warning));
  }
  warningRoot.hidden = false;
}

function scopeLabel(scope: Scope): string {
  if (scope === "running") return "running sessions";
  if (scope === "recent") return "recent sessions";
  if (scope === "all") return "all projects";
  return "current project";
}

function hideContent(): void {
  emptyRoot.hidden = true;
  skeletonRoot.hidden = true;
  listRoot.hidden = true;
  moreNote.hidden = true;
}

function copyText(text: string, okMessage = "Copied"): void {
  void (async () => {
    try {
      await host.writeClipboard(text);
      toast("success", okMessage);
    } catch (error) {
      toast("error", `Copy failed: ${actionError(error)}`);
    }
  })();
}

function showBanner(tone: BannerTone, heading: string, body: string): void {
  hideContent();
  clearBanner();
  const copyValue = body.trim() || heading;
  banner = mountBanner(notice, {
    tone,
    title: heading,
    body,
    action: {
      label: "Copy Text",
      onClick: () => {
        copyText(copyValue, "Message copied");
      },
    },
  });
}

function showEmpty(title: string, body: string): void {
  clearBanner();
  hideContent();
  const wrap = div("empty");
  const icon = div("empty-icon");
  icon.innerHTML = CHECK_ICON;
  wrap.append(
    icon,
    el("div", "empty-title", title),
    el("div", "empty-body", body),
  );
  emptyRoot.replaceChildren(wrap);
  emptyRoot.hidden = false;
}

function setBadge(count: number | null): void {
  countBadge.hidden = count == null || count <= 0;
  if (count != null && count > 0)
    countBadge.textContent = String(Math.min(999, count));
  void host
    .setBadge(count != null && count > 0 ? Math.min(999, count) : null)
    .catch(() => {});
}

function setRefreshing(loading: boolean): void {
  refreshButton.classList.toggle("loading", loading);
  refreshButton.disabled = loading;
}

function relativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
  });
}

function fullDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleString("en", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
}

function toast(kind: "info" | "success" | "error", message: string): void {
  void host.toast({ kind, message }).catch(() => {});
}

function actionError(error: unknown): string {
  return error instanceof HostRequestError
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error);
}

function runAction(
  onClick: () => Promise<void>,
  okMessage: string,
): void {
  void (async () => {
    try {
      await onClick();
      toast("success", okMessage);
    } catch (error) {
      toast("error", `Action failed: ${actionError(error)}`);
    }
  })();
}

function wireAction(
  button: HTMLButtonElement,
  onClick: () => Promise<void>,
  okMessage: string,
): void {
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    runAction(onClick, okMessage);
  });
}

async function browseMergeRequest(url: string): Promise<void> {
  await host.openUrl(url);
  try {
    await host.openSurface("plugin:gitlab-mr");
  } catch {
    // The host may reject reopening the panel on some surfaces.
  }
}

function actionButton(
  label: string,
  onClick: () => Promise<void>,
  okMessage: string,
  primary = false,
): HTMLButtonElement {
  const button = el("button", primary ? "act-btn primary" : "act-btn", label);
  button.type = "button";
  wireAction(button, onClick, okMessage);
  return button;
}

function metaButton(
  label: string,
  icon: string,
  onClick: () => Promise<void>,
  okMessage: string,
  title?: string,
): HTMLButtonElement {
  const button = el("button", "meta-btn");
  button.type = "button";
  if (title) button.title = title;
  const iconWrap = el("span", "meta-btn-icon");
  iconWrap.innerHTML = icon;
  button.append(iconWrap, document.createTextNode(label));
  wireAction(button, onClick, okMessage);
  return button;
}

function setSettingsStatus(
  text: string,
  tone: "info" | "success" | "error" = "info",
): void {
  if (!settingsStatus) return;
  settingsStatus.replaceChildren();
  settingsStatus.appendChild(el("span", "settings-status-text", text));
  if (tone === "error" && text) {
    const copy = el("button", "meta-btn", "Copy Text");
    copy.type = "button";
    copy.addEventListener("click", () => {
      copyText(text, "Message copied");
    });
    settingsStatus.appendChild(copy);
  }
  settingsStatus.dataset.tone = tone;
  settingsStatus.hidden = !text;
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
      // Ignore malformed referrers.
    }
  }
  for (const raw of candidates) {
    try {
      const url = new URL(raw);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

async function saveSetting(
  id: string,
  value: string,
  secret: boolean,
): Promise<boolean> {
  setSettingsStatus("Saving…");
  try {
    const origin = appBaseUrl();
    const response = await host.serviceRequest({
      method: "POST",
      path: "/settings",
      body: JSON.stringify({ id, value, secret, ...(origin ? { origin } : {}) }),
    });
    let result: SettingsSaveResponse | null = null;
    if (typeof response.body === "string") {
      try {
        result = JSON.parse(response.body) as SettingsSaveResponse;
      } catch {
        result = null;
      }
    }
    if (response.status !== 200 || !result || result.ok !== true) {
      throw new Error(
        result?.message || `The service answered HTTP ${response.status}.`,
      );
    }
    if (result.settings && typeof result.settings === "object") {
      settingsSnapshot = publicSettingsSnapshot(result.settings);
    } else if (secret) {
      delete settingsSnapshot[id];
    } else {
      settingsSnapshot[id] = value;
    }
    if (Array.isArray(result.secretsSet)) {
      tokenConfigured = result.secretsSet.includes("token");
    }
    setSettingsStatus("Saved", "success");
    if (id === "display-scope" || id === "display-recent-hours") {
      try {
        await host.serviceRequest({
          method: "POST",
          path: "/status",
          ...(directory ? { query: { directory } } : {}),
          body: JSON.stringify({ id: "refresh" }),
        });
      } catch {
        // The main view refreshes when settings close.
      }
    }
    return true;
  } catch (error) {
    const message = actionError(error);
    setSettingsStatus(`Could not save: ${message}`, "error");
    toast("error", `Could not save settings: ${message}`);
    return false;
  }
}

function settingsFieldControl(field: SettingsFieldDef): HTMLElement {
  if (field.kind === "select") {
    const select = el("select", "settings-control");
    select.id = `set-${field.id}`;
    for (const option of field.options ?? []) {
      const optionElement = el("option", undefined, option.label);
      optionElement.value = option.value;
      select.append(optionElement);
    }
    const current = settingValue(settingsSnapshot, field);
    select.value = [...select.options].some(
      (option) => option.value === current,
    )
      ? current
      : (field.default ?? "");
    select.addEventListener("change", () => {
      void saveSetting(field.id, select.value, false);
    });
    return select;
  }
  const input = el("input", "settings-control");
  input.id = `set-${field.id}`;
  input.type = field.kind === "secret" ? "password" : "text";
  input.autocomplete = "off";
  if (field.kind === "secret") {
    input.value = "";
    input.placeholder = tokenConfigured
      ? "Configured — leave blank to keep current token"
      : (field.placeholder ?? "Access token");
    input.addEventListener("change", () => {
      const value = input.value.trim();
      if (!value) return;
      void saveSetting(field.id, value, true).then((saved) => {
        if (!saved) return;
        input.value = "";
        input.placeholder = "Token saved";
      });
    });
  } else {
    const current = settingValue(settingsSnapshot, field);
    input.value = current;
    if (field.placeholder) input.placeholder = field.placeholder;
    input.addEventListener("change", () => {
      const value = input.value.trim();
      if (!value || value === current) return;
      void saveSetting(field.id, value, false);
    });
  }
  return input;
}

function renderSettingsForm(): void {
  if (!settingsRoot) return;
  settingsRoot.replaceChildren();
  const head = div("settings-head");
  head.append(el("div", "settings-title", "Settings"));
  const back = el("button", "settings-back");
  back.type = "button";
  const backIcon = el("span", "settings-back-icon");
  backIcon.innerHTML = BACK_ICON;
  back.append(backIcon, document.createTextNode("Back"));
  back.addEventListener("click", () => {
    setSettingsOpen(false);
  });
  head.append(back);
  settingsStatus = div("settings-status");
  settingsStatus.hidden = true;
  settingsRoot.append(
    head,
    settingsStatus,
    el("div", "settings-hint", "Changes save automatically."),
  );
  for (const section of SETTINGS_SECTIONS) {
    const block = div("settings-section");
    block.append(el("div", "settings-section-title", section.title));
    for (const field of section.fields) {
      const row = div("settings-field");
      const label = el("label", "settings-label", field.label);
      label.htmlFor = `set-${field.id}`;
      row.append(label, settingsFieldControl(field));
      block.append(row);
    }
    settingsRoot.append(block);
  }
}

async function refreshSettingsSnapshot(): Promise<void> {
  try {
    const response = await host.serviceRequest({ method: "GET", path: "/settings" });
    if (response.status !== 200 || typeof response.body !== "string") return;
    const data = JSON.parse(response.body) as {
      ok?: boolean;
      settings?: Record<string, string>;
      tokenConfigured?: boolean;
    };
    if (!data.ok) return;
    if (data.settings && typeof data.settings === "object") {
      settingsSnapshot = publicSettingsSnapshot(data.settings);
    }
    tokenConfigured = Boolean(data.tokenConfigured);
    if (settingsOpen && !settingsRoot.contains(document.activeElement)) {
      settingsStatus = null;
      renderSettingsForm();
    }
  } catch {
    // The form falls back to the host ready settings.
  }
}

function setSettingsOpen(open: boolean): void {
  settingsOpen = open;
  settingsButton.classList.toggle("active", open);
  if (open) {
    clearBanner();
    clearWarnings();
    hideContent();
    projectRow.hidden = true;
    mainView.hidden = true;
    settingsRoot.hidden = false;
    renderSettingsForm();
    void refreshSettingsSnapshot();
    return;
  }
  settingsRoot.hidden = true;
  settingsRoot.replaceChildren();
  mainView.hidden = false;
  void load();
}

function buildReviewPrompt(mr: MrItem, project: string): string {
  const author = mr.author ? `@${mr.author}` : "unknown author";
  return [
    `Review merge request !${mr.iid}: ${mr.title}`,
    `Project: ${project}`,
    `Author: ${author}`,
    `URL: ${mr.web_url}`,
    `Branches: ${mr.source_branch} → ${mr.target_branch}`,
    "",
    "Analyze the changes in this merge request, highlight potential risks or issues, and suggest improvements.",
  ].join("\n");
}

function buildCard(
  mr: MrItem,
  project: string,
  session: SessionTarget | null = null,
): HTMLElement {
  const card = div("mr-card");
  card.dataset.draft = mr.draft ? "true" : "false";
  const reviewPrompt = buildReviewPrompt(mr, project);
  const askAgent = () =>
    host.compose({ text: reviewPrompt, mode: "append" });

  const openButton = el("button", "mr-open");
  openButton.type = "button";
  openButton.title = "Ask agent about this merge request";
  openButton.setAttribute(
    "aria-label",
    `Ask agent about merge request !${mr.iid}: ${mr.title}`,
  );
  wireAction(openButton, askAgent, "Prompt added to chat");

  const top = div("mr-top");
  top.append(el("span", "state-dot"), el("span", "iid", `!${mr.iid}`));
  if (mr.draft) top.append(el("span", "draft-badge", "Draft"));

  const branches = el("span", "branches");
  branches.title = `${mr.source_branch} → ${mr.target_branch}`;
  branches.append(
    el("span", undefined, mr.source_branch),
    el("span", "arrow", "→"),
    el("span", undefined, mr.target_branch),
  );
  const time = el("span", "time", relativeTime(mr.updated_at));
  time.title = fullDate(mr.updated_at);
  top.append(branches, time);

  const title = el("div", "mr-title", mr.title);
  openButton.append(top, title);

  const meta = div("mr-meta");
  const authorLabel = mr.author ? `@${mr.author}` : "unknown author";
  const avatar = el(
    "span",
    "avatar",
    (mr.author || "?").slice(0, 1).toUpperCase(),
  );
  avatar.setAttribute("aria-hidden", "true");
  const metaActions = div("meta-actions");
  if (session) {
    const sessionButton = metaButton(
      "Session",
      SESSION_ICON,
      () => host.openSession(session.id),
      "Session opened",
      session.active
        ? `Open active session: ${session.title}`
        : `Open latest session: ${session.title}`,
    );
    metaActions.append(sessionButton);
  }
  metaActions.append(
    metaButton(
      "Browse",
      BROWSE_ICON,
      () => browseMergeRequest(mr.web_url),
      "Opened in GitLab",
      "Browse merge request in GitLab",
    ),
  );
  meta.append(avatar, el("span", "author", authorLabel), metaActions);

  const actions = div("mr-actions");
  actions.append(
    actionButton("Ask agent", askAgent, "Prompt added to chat", true),
    actionButton(
      "Attach",
      () =>
        host.attach({
          providerId: "gitlab-mr",
          id: `!${mr.iid}`,
          title: `${mr.title} (!${mr.iid})`,
          url: mr.web_url,
          kind: "pull",
          ...(mr.author ? { author: mr.author } : {}),
          branches: { head: mr.source_branch, base: mr.target_branch },
          text: `GitLab merge request !${mr.iid} in ${project}: ${mr.title}`,
        }),
      "Attached to chat",
    ),
    actionButton(
      "Copy link",
      () => host.writeClipboard(mr.web_url),
      "MR link copied",
    ),
  );

  card.append(openButton, meta, actions);
  card.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest("button")) return;
    runAction(askAgent, "Prompt added to chat");
  });
  return card;
}

async function resolveSessionTargets(
  groups: ProjectGroup[],
): Promise<Map<string, SessionTarget>> {
  const targets = new Map<string, SessionTarget>();
  const wanted = groups.filter(
    (group) => group.mrs.length > 0 && (group.directories?.length ?? 0) > 0,
  );
  if (
    wanted.length === 0 ||
    typeof host.listProjects !== "function" ||
    typeof host.listSessions !== "function"
  ) {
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
  for (const project of projects)
    projectByDir.set(directoryKey(project.directory), project.id);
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
              if (
                worktree.status === "invalid" ||
                worktree.status === "missing"
              )
                continue;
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

function renderData(
  data: Extract<MrResponse, { ok: true }>,
  sessionTargets: Map<string, SessionTarget>,
): void {
  clearBanner();
  hideContent();
  skeletonRoot.hidden = true;
  renderWarnings(data.warnings ?? []);
  if (data.scope === "current") {
    const group = data.projects[0];
    projectLabel.textContent = group?.project ?? "";
    projectRow.title = group?.project ?? "";
    projectRow.hidden = !group;
  } else {
    projectLabel.textContent = `${data.checked} project${data.checked === 1 ? "" : "s"} · ${scopeLabel(data.scope)}`;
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
        : data.scope === "current"
          ? `Everything is up to date in ${current ?? "this project"}.`
          : `Everything is up to date across ${data.checked} project${data.checked === 1 ? "" : "s"}.`;
    showEmpty("No open merge requests", body);
    return;
  }

  const list = div("mr-list");
  list.setAttribute("role", "list");
  let shown = 0;
  for (const group of groups) {
    const section = div("project-group");
    if (data.scope !== "current" || groups.length > 1) {
      const head = div("group-head");
      const icon = el("span", "group-icon");
      icon.innerHTML = REPO_ICON;
      const name = el("span", "group-project", group.project);
      name.title = group.project;
      head.append(
        icon,
        name,
        el("span", "group-count", String(group.total ?? group.mrs.length)),
      );
      section.append(head);
    }
    const cards = div("group-cards");
    for (const mr of group.mrs) {
      cards.append(
        buildCard(mr, group.project, sessionTargets.get(group.project) ?? null),
      );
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
  const header = div("head");
  const brand = div("brand");
  const mark = el("span", "brand-mark", "!");
  mark.setAttribute("aria-hidden", "true");
  countBadge = el("span", "count-pill");
  countBadge.hidden = true;
  brand.append(mark, el("div", "title", "GitLab MRs"), countBadge);

  const actionsGroup = div("head-actions");
  settingsButton = el("button", "icon-btn");
  settingsButton.type = "button";
  settingsButton.title = "GitLab MRs settings";
  settingsButton.setAttribute("aria-label", "GitLab MRs settings");
  settingsButton.innerHTML = SETTINGS_ICON;
  settingsButton.addEventListener("click", () => {
    setSettingsOpen(!settingsOpen);
  });
  refreshButton = el("button", "icon-btn");
  refreshButton.type = "button";
  refreshButton.title = "Refresh";
  refreshButton.setAttribute("aria-label", "Refresh merge requests");
  refreshButton.innerHTML = REFRESH_ICON;
  refreshButton.addEventListener("click", () => {
    void refresh();
  });
  actionsGroup.append(settingsButton, refreshButton);
  header.append(brand, actionsGroup);

  projectRow = div("project-row");
  projectRow.hidden = true;
  projectRow.innerHTML = REPO_ICON;
  projectLabel = el("span", "project");
  projectRow.append(projectLabel);

  const body = div("body");
  notice = div("notice");
  warningRoot = div("warnings");
  warningRoot.hidden = true;
  emptyRoot = div("empty-host");
  skeletonRoot = div("skeleton-wrap");
  skeletonRoot.hidden = true;
  skeletonRoot.append(
    div("skeleton-card"),
    div("skeleton-card"),
    div("skeleton-card"),
  );
  listRoot = div("list-host");
  listRoot.hidden = true;
  moreNote = div("more-note");
  moreNote.hidden = true;
  mainView = div("main-view");
  mainView.append(
    notice,
    warningRoot,
    emptyRoot,
    skeletonRoot,
    listRoot,
    moreNote,
  );
  settingsRoot = div("settings-host");
  settingsRoot.hidden = true;
  body.append(mainView, settingsRoot);
  root.replaceChildren(header, projectRow, body);

  window.setInterval(() => {
    if (!settingsOpen && !inFlight && !document.hidden) void load();
  }, 10_000);
}

function resetForDirectory(): void {
  hasRendered = false;
  clearBanner();
  clearWarnings();
  hideContent();
  projectRow.hidden = true;
  projectLabel.textContent = "";
  setBadge(null);
}

async function refresh(): Promise<void> {
  try {
    await host.serviceRequest({
      method: "POST",
      path: "/status",
      ...(directory ? { query: { directory } } : {}),
      body: JSON.stringify({ id: "refresh" }),
    });
  } catch {
    // The following read reports an unavailable service.
  }
  await load();
}

async function load(): Promise<void> {
  if (settingsOpen) return;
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
      method: "GET",
      path: "/mrs",
      query: directory ? { directory, locale } : { locale },
    });
    if (current !== loadSeq) return;
    if (result.status !== 200 || typeof result.body !== "string") {
      throw new Error(`The service answered HTTP ${result.status}.`);
    }
    const data = JSON.parse(result.body) as MrResponse;
    if (!data || typeof data !== "object" || typeof data.ok !== "boolean") {
      throw new Error("Unexpected response from the service.");
    }
    if (!data.ok) {
      resetForDirectory();
      showBanner(
        data.kind === "config" ? "warning" : "error",
        data.kind === "config"
          ? "Configuration needed"
          : "Could not load merge requests",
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
        ? error.code === "NO_SERVICE"
          ? "Allow this extension's local service in Settings → Extensions."
          : `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    showBanner("error", "Could not load merge requests", message);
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
  if (typeof ctx.locale === "string" && ctx.locale) locale = ctx.locale;
  settingsSnapshot = publicSettingsSnapshot(ctx.settings);
  if (!mounted) {
    mounted = true;
    buildUi();
    host.onSettings((next) => {
      settingsSnapshot = publicSettingsSnapshot(next);
      if (settingsOpen && !settingsRoot.contains(document.activeElement)) {
        setSettingsStatus("");
        settingsStatus = null;
        renderSettingsForm();
      }
    });
  }
  const directoryChanged = ctx.directory !== directory;
  if (directoryChanged) {
    directory = ctx.directory;
    resetForDirectory();
  }
  if (!settingsOpen && directoryChanged) void load();
});
