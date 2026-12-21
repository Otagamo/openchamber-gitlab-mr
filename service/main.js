// service/main.ts
import { createServer } from "node:http";

// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = /* @__PURE__ */ new WeakMap();
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== void 0)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1e3));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;

// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);

// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 6e4;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);

// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 3e4;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 6e4;
var MENTIONS_IDLE_MS = 10 * 6e4;
var ServiceHostError = class extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
};
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token2 = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token2)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token2}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== void 0)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === void 0 ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== void 0)
          input.unset = update.unset;
        if (update?.replace !== void 0)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};

// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 6e4;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);

// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 6e4;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 6e4;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 6e4;
var TRACKER_PROVIDER_IDLE_MS = 10 * 6e4;
var QUOTA_PROVIDER_IDLE_MS = 10 * 6e4;

// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);

// service/gitlab.ts
function cleanText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function safeWebUrl(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}
function sanitizeMergeRequest(raw) {
  if (!raw || typeof raw !== "object") return null;
  const row = raw;
  const iid = typeof row.iid === "number" && Number.isFinite(row.iid) ? row.iid : null;
  const title = cleanText(row.title, 200);
  const webUrl = safeWebUrl(row.web_url);
  if (iid == null || !title || !webUrl) return null;
  const authorRaw = row.author;
  const author = cleanText(authorRaw?.username, 80) || cleanText(authorRaw?.name, 80) || "";
  return {
    iid,
    title,
    web_url: webUrl,
    source_branch: cleanText(row.source_branch, 200),
    target_branch: cleanText(row.target_branch, 200),
    draft: row.draft === true || row.work_in_progress === true,
    author,
    updated_at: cleanText(row.updated_at, 40)
  };
}
function failure(kind, message, status = null) {
  return { ok: false, kind, status, message };
}
async function listMergeRequests(input) {
  const { fetchImpl, host, token: token2, project } = input;
  const perPage = input.perPage ?? 15;
  const timeoutMs = input.timeoutMs ?? 1e4;
  const base = `https://${host}/api/v4/projects/${encodeURIComponent(project)}/merge_requests`;
  const query = new URLSearchParams({
    state: "opened",
    scope: "all",
    order_by: "updated_at",
    sort: "desc",
    per_page: String(perPage)
  });
  let response;
  try {
    response = await fetchImpl(`${base}?${query.toString()}`, {
      method: "GET",
      headers: {
        "PRIVATE-TOKEN": token2,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return failure("network", "Timed out while querying GitLab.");
    }
    return failure("network", "Could not connect to GitLab.");
  }
  const status = response.status;
  if (status === 401) return failure("unauthorized", "Invalid or expired token.", status);
  if (status === 403) {
    return failure("forbidden", "Token lacks permission (use the read_api scope) or project access was denied.", status);
  }
  if (status === 404) {
    return failure("not-found", `Project not found or no access: ${project}.`, status);
  }
  if (status === 429) {
    return failure("rate-limit", "GitLab rate-limited requests. Try again shortly.", status);
  }
  if (status >= 500) return failure("server", `GitLab answered HTTP ${status}.`, status);
  if (!response.ok) return failure("server", `GitLab answered HTTP ${status}.`, status);
  let body;
  try {
    body = JSON.parse(await response.text());
  } catch {
    return failure("invalid-response", "Unexpected response from GitLab.", status);
  }
  if (!Array.isArray(body)) {
    return failure("invalid-response", "Unexpected response from GitLab.", status);
  }
  const mrs = body.map(sanitizeMergeRequest).filter((mr) => mr !== null);
  const totalHeader = response.headers.get("x-total");
  const total = totalHeader && /^\d+$/.test(totalHeader.trim()) ? Number(totalHeader.trim()) : null;
  return { ok: true, mrs, total };
}

// service/git-remote.ts
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
var defaultFs = {
  stat: (path) => stat(path),
  readFile: (path) => readFile(path, "utf8")
};
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
function cleanProjectPath(path) {
  let cleaned = path.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (cleaned.toLowerCase().endsWith(".git")) cleaned = cleaned.slice(0, -4);
  return cleaned.replace(/\/+$/, "");
}
function parseRemoteUrl(remote) {
  const raw = remote.trim();
  if (!raw) return null;
  let host = "";
  let rawPath = "";
  if (raw.includes("://")) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!url.hostname) return null;
    host = url.hostname.toLowerCase();
    rawPath = safeDecode(url.pathname);
  } else {
    const colon = raw.indexOf(":");
    if (colon < 0) return null;
    const authority = raw.slice(0, colon).replace(/^[^@]*@/, "");
    if (!authority) return null;
    host = authority.toLowerCase();
    rawPath = raw.slice(colon + 1).replace(/^\/+/, "");
  }
  const path = cleanProjectPath(rawPath);
  if (!host || !path) return null;
  return { host, path };
}
function parseRemotes(gitConfig) {
  const remotes = [];
  let current = null;
  const text = gitConfig.replace(/^\uFEFF/, "");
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
function pickRemote(gitConfig, preferredHost) {
  const parsed = parseRemotes(gitConfig).flatMap((entry) => {
    const remote = parseRemoteUrl(entry.url);
    return remote ? [{ name: entry.name, remote }] : [];
  });
  if (parsed.length === 0) return null;
  const host = preferredHost?.trim().toLowerCase();
  const matching = host ? parsed.filter((entry) => entry.remote.host === host) : [];
  const pool = matching.length > 0 ? matching : parsed;
  const preferred = ["origin", "upstream"];
  for (const name of preferred) {
    const found = pool.find((entry) => entry.name === name);
    if (found) return found;
  }
  return pool[0] ?? null;
}
function parseGitDir(gitFile) {
  const match = /^\s*gitdir:\s*(.+?)\s*$/m.exec(gitFile.replace(/^\uFEFF/, ""));
  return match?.[1] ?? null;
}
async function readConfigFromGitDir(gitdir, directory, fs) {
  const resolvedGitDir = isAbsolute(gitdir) ? gitdir : resolve(directory, gitdir);
  const candidates = [
    join(resolvedGitDir, "config"),
    resolve(resolvedGitDir, "..", "..", "config")
  ];
  for (const candidate of candidates) {
    try {
      return await fs.readFile(candidate);
    } catch {
    }
  }
  return null;
}
async function readGitConfig(directory, fs) {
  const dotGit = join(directory, ".git");
  let info;
  try {
    info = await fs.stat(dotGit);
  } catch {
    return null;
  }
  if (info.isDirectory()) {
    try {
      return await fs.readFile(join(dotGit, "config"));
    } catch {
      return null;
    }
  }
  if (info.isFile()) {
    let content;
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
async function resolveGitProject(directory, fs = defaultFs, preferredHost) {
  const dir = directory?.trim();
  if (!dir) return { ok: false, reason: "no-project" };
  const gitConfig = await readGitConfig(dir, fs);
  if (gitConfig == null) return { ok: false, reason: "not-a-repo" };
  const picked = pickRemote(gitConfig, preferredHost);
  if (!picked) return { ok: false, reason: "no-remote" };
  return {
    ok: true,
    host: picked.remote.host,
    project: picked.remote.path,
    remote: picked.name
  };
}

// service/status-view.ts
var ROWS_SHOWN = 15;
var MAX_ROWS = 16;
var LABEL_MAX = 60;
var TITLE_MAX = 200;
var NOTE_MAX = 300;
var SUMMARY_MAX = 60;
var TOOLTIP_MAX = 200;
function clip(value, max) {
  const flat = value.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}\u2026`;
}
function note(id, text, tone) {
  return { kind: "note", id, text: clip(text, NOTE_MAX), tone };
}
function mrRow(mr) {
  const title = clip(mr.title, TITLE_MAX);
  const branch = mr.source_branch ? ` \xB7 ${mr.source_branch}` : "";
  const author = mr.author ? `@${mr.author}` : "";
  return {
    kind: "line",
    id: `mr-${mr.iid}`,
    label: clip(`!${mr.iid}${branch}`, LABEL_MAX),
    icon: "git-merge-line",
    dot: mr.draft ? "muted" : "success",
    content: {
      kind: "chips",
      chips: [
        {
          id: `open-${mr.iid}`,
          label: clip(title, LABEL_MAX),
          tone: mr.draft ? "muted" : "accent",
          url: mr.web_url
        }
      ]
    },
    ...mr.draft ? { badge: { label: "Draft", tone: "warning" } } : {},
    tooltip: clip(`${title} \u2014 ${[author, `${mr.source_branch} \u2192 ${mr.target_branch}`].filter(Boolean).join(" \xB7 ")}`, TOOLTIP_MAX)
  };
}
function buildStatusView(input) {
  const controls = [{ kind: "button", id: "refresh", label: "Refresh" }];
  if (input.kind === "config") {
    return { rows: [note("config", input.message, "warning")], controls };
  }
  if (input.kind === "error") {
    return { rows: [note("api-error", input.message, input.tone ?? "warning")], controls };
  }
  const shown = input.mrs.slice(0, ROWS_SHOWN);
  const rows = shown.map(mrRow);
  if (shown.length === 0) {
    rows.push(note("empty", "No open merge requests in this project.", "muted"));
  } else if (input.total != null && input.total > input.mrs.length) {
    if (rows.length < MAX_ROWS) {
      rows.push(note("more", `+${input.total - input.mrs.length} more open merge requests in GitLab.`, "muted"));
    }
  }
  const count = input.total ?? input.mrs.length;
  const summary = clip(`${count} open \xB7 ${input.project}`, SUMMARY_MAX);
  return {
    rows: rows.slice(0, MAX_ROWS),
    controls,
    ...summary ? { summary } : {}
  };
}

// service/app.ts
var SETTINGS_DEFAULTS = { hostDefault: "gitlab.com" };
var BODY_MAX_BYTES = 16384;
function normalizeHost(value) {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.pathname && url.pathname !== "/") return null;
  if (url.search || url.hash) return null;
  if (!url.hostname) return null;
  return url.host.toLowerCase();
}
function hostnameOf(host) {
  try {
    return new URL(`https://${host}`).hostname.toLowerCase();
  } catch {
    return host.toLowerCase();
  }
}
function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload)
  });
  res.end(payload);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > BODY_MAX_BYTES) throw new Error("body-too-large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function createStatusService(options) {
  const now = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? 1e4;
  const timeoutMs = options.timeoutMs ?? 1e4;
  const perPage = options.perPage ?? 15;
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolveProject = options.resolveProject ?? ((directory, preferredHost) => resolveGitProject(directory, void 0, preferredHost));
  const logger = options.logger ?? ((message) => process.stderr.write(`${message}
`));
  const cache = /* @__PURE__ */ new Map();
  const getSettings = async () => {
    const settings = await options.readSettings();
    const host = normalizeHost(settings.host ?? SETTINGS_DEFAULTS.hostDefault);
    const token2 = (settings.token ?? "").trim();
    return { host, token: token2 };
  };
  const gather = async (directory) => {
    let settings;
    try {
      settings = await getSettings();
    } catch {
      return { kind: "error", message: "Could not read the extension settings.", tone: "error" };
    }
    if (!settings.host) {
      return {
        kind: "config",
        message: "Invalid host. Use an HTTPS hostname, such as gitlab.com or gitlab.wefor.com.br."
      };
    }
    if (!settings.token) {
      return {
        kind: "config",
        message: `Configure the host (${hostnameOf(settings.host)}) and token in Settings \u2192 Extensions \u2192 GitLab MRs.`
      };
    }
    if (!directory) {
      return { kind: "error", message: "No project open.", tone: "warning" };
    }
    const configuredHostname = hostnameOf(settings.host);
    let project;
    try {
      project = await resolveProject(directory, configuredHostname);
    } catch {
      return { kind: "error", message: "Could not read this project's Git remote.", tone: "warning" };
    }
    if (!project.ok) {
      const message = project.reason === "not-a-repo" ? "This project is not a Git repository." : project.reason === "no-remote" ? "No Git repository remote found in this project." : "No project open.";
      return { kind: "error", message, tone: "warning" };
    }
    if (project.host !== configuredHostname) {
      return {
        kind: "config",
        message: `Remote points to ${project.host}, but the configured host is ${configuredHostname}. Update the host in Settings \u2192 Extensions.`
      };
    }
    const key = `${settings.host}
${project.project}`;
    const cached = cache.get(key);
    let result;
    if (cached && now() - cached.at < cacheTtlMs) {
      result = cached.result;
    } else {
      result = await listMergeRequests({
        fetchImpl,
        host: settings.host,
        token: settings.token,
        project: project.project,
        perPage,
        timeoutMs
      });
      cache.set(key, { at: now(), result });
      if (cache.size > 200) cache.clear();
    }
    if (!result.ok) {
      return {
        kind: "error",
        message: result.message,
        tone: result.kind === "invalid-response" || result.kind === "server" ? "error" : "warning"
      };
    }
    return { kind: "ok", project: project.project, mrs: result.mrs, total: result.total };
  };
  const buildView = async (directory) => {
    const state = await gather(directory);
    if (state.kind === "ok") {
      return buildStatusView({ kind: "ok", project: state.project, mrs: state.mrs, total: state.total });
    }
    return buildStatusView(state);
  };
  const buildPanel = async (directory) => {
    const state = await gather(directory);
    if (state.kind === "ok") {
      return { ok: true, project: state.project, mrs: state.mrs, total: state.total };
    }
    return { ok: false, message: state.message, kind: state.kind };
  };
  const directoryFrom = (req, url) => {
    const headerDirectory = req.headers["x-openchamber-directory"];
    const directory = url.searchParams.get("directory")?.trim() || (typeof headerDirectory === "string" ? headerDirectory.trim() : "");
    return directory || null;
  };
  const route = async (req, res) => {
    if (req.headers.authorization !== `Bearer ${options.token}`) {
      json(res, 401, { error: "unauthorized" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") {
      if (req.method !== "GET") {
        json(res, 405, { error: "method-not-allowed" });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === "/mrs") {
      if (req.method !== "GET") {
        json(res, 405, { error: "method-not-allowed" });
        return;
      }
      json(res, 200, await buildPanel(directoryFrom(req, url)));
      return;
    }
    if (url.pathname !== "/status") {
      json(res, 404, { error: "not-found" });
      return;
    }
    if (req.method === "GET") {
      json(res, 200, await buildView(directoryFrom(req, url)));
      return;
    }
    if (req.method === "POST") {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        json(res, 400, { message: "Invalid request." });
        return;
      }
      const id = body && typeof body === "object" ? body.id : void 0;
      if (id === "refresh") {
        cache.clear();
        json(res, 200, { ok: true });
        return;
      }
      json(res, 400, { message: "Unknown action." });
      return;
    }
    json(res, 405, { error: "method-not-allowed" });
  };
  const handle = (req, res) => {
    void route(req, res).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      logger(`gitlab-mr service error: ${message}`);
      if (!res.headersSent) {
        json(res, 500, { error: "internal" });
      } else {
        res.end();
      }
    });
  };
  return { handle, clearCache: () => cache.clear() };
}

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port <= 0 || !token) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}
var serviceHost = createServiceHost({ env: process.env });
var service = createStatusService({
  token,
  readSettings: () => serviceHost.readSettings(),
  fetchImpl: fetch
});
var server = createServer(service.handle);
server.on("error", (error) => {
  console.error(`gitlab-mr service failed: ${error.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`gitlab-mr service listening on 127.0.0.1:${port}`);
});
function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2e3).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
