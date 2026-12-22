import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import {
  createStatusService,
  normalizeHost,
  parseDisplayConfig,
  type StatusServiceOptions,
} from "./app.ts";
import type { ProjectResolution } from "./git-remote.ts";
import { createMemoryWatchStateStore } from "./notifications.ts";

const SERVICE_TOKEN = "service-secret-token";
const PAT = "pat-secret-token";

type TestServiceOptions = Partial<StatusServiceOptions> & {
  settings?: Record<string, string>;
  resolved?: ProjectResolution;
};

async function startService(options: TestServiceOptions = {}) {
  let now = 1_000_000;
  const fetchCalls: string[] = [];
  const settings = {
    host: "gitlab.wefor.com.br",
    token: PAT,
    "display-scope": "current",
    ...(options.settings ?? {}),
  };
  const resolved: ProjectResolution = options.resolved ?? {
    ok: true,
    host: "gitlab.wefor.com.br",
    project: "desenvolvimento/app",
    remote: "origin",
  };

  const defaultFetch = (async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input));
    return new Response(
      JSON.stringify([
        {
          iid: 12,
          title: "Fix login",
          web_url:
            "https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/12",
          source_branch: "feature/login",
          target_branch: "main",
          draft: false,
          author: { username: "otagamo" },
        },
      ]),
      { status: 200, headers: { "x-total": "1" } },
    );
  }) as typeof fetch;

  const service = createStatusService({
    token: SERVICE_TOKEN,
    readSettings: options.readSettings ?? (async () => settings),
    fetchImpl: options.fetchImpl ?? defaultFetch,
    resolveProject: options.resolveProject ?? (async () => resolved),
    now: options.now ?? (() => now),
    cacheTtlMs: options.cacheTtlMs ?? 10_000,
    timeoutMs: options.timeoutMs ?? 2_000,
    logger: options.logger ?? (() => {}),
    env: options.env,
    stateFilePath: options.stateFilePath,
    stateStore: options.stateStore,
    notify: options.notify,
    getWatchDirectories: options.getWatchDirectories,
    getDisplayDirectories: options.getDisplayDirectories,
    writeHostSetting: options.writeHostSetting,
    watchHeartbeatMs: options.watchHeartbeatMs,
  });

  const server: Server = createServer(service.handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const base = `http://127.0.0.1:${address.port}`;

  return {
    base,
    fetchCalls,
    service,
    advance: (ms: number) => {
      now += ms;
    },
    close: async () => {
      service.stopWatching();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function req(
  base: string,
  path: string,
  init: RequestInit = {},
  auth = true,
): Promise<{ status: number; body: any; text: string }> {
  const headers = new Headers(init.headers);
  if (auth) headers.set("Authorization", `Bearer ${SERVICE_TOKEN}`);
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

const DIR = encodeURIComponent("C:\\Projetos\\app");

test("service enforces bearer auth, health and routing", async (t) => {
  const svc = await startService();
  t.after(() => svc.close());

  assert.equal((await req(svc.base, "/health", {}, false)).status, 401);
  assert.equal(
    (
      await req(
        svc.base,
        "/health",
        { headers: { Authorization: "Bearer wrong" } },
        false,
      )
    ).status,
    401,
  );
  const health = await req(svc.base, "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { ok: true });
  assert.equal(
    (await req(svc.base, "/health", { method: "POST" })).status,
    405,
  );
  assert.equal((await req(svc.base, "/nope")).status, 404);
});

test("status reports configuration problems as warning notes", async (t) => {
  const missingToken = await startService({
    settings: { host: "gitlab.wefor.com.br", token: "" },
  });
  t.after(() => missingToken.close());
  const noToken = await req(missingToken.base, `/status?directory=${DIR}`);
  assert.equal(noToken.status, 200);
  assert.equal(guestStatusViewSchema.safeParse(noToken.body).success, true);
  assert.equal(noToken.body.rows[0].kind, "note");
  assert.match(noToken.body.rows[0].text, /Configure the host/);
  assert.equal(missingToken.fetchCalls.length, 0);

  const badHost = await startService({
    settings: { host: "http://gitlab.wefor.com.br/proj", token: PAT },
  });
  t.after(() => badHost.close());
  const invalid = await req(badHost.base, `/status?directory=${DIR}`);
  assert.match(invalid.body.rows[0].text, /Invalid host/);

  const mismatched = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT },
    resolved: {
      ok: true,
      host: "gitlab.com",
      project: "otagamo/x",
      remote: "origin",
    },
  });
  t.after(() => mismatched.close());
  const mismatch = await req(mismatched.base, `/status?directory=${DIR}`);
  assert.match(mismatch.body.rows[0].text, /Remote points to gitlab\.com/);
  assert.equal(mismatched.fetchCalls.length, 0);

  const settingsError = await startService({
    readSettings: async () => {
      throw new Error("host callback failed");
    },
  });
  t.after(() => settingsError.close());
  const failed = await req(settingsError.base, `/status?directory=${DIR}`);
  assert.equal(failed.status, 200);
  assert.equal(guestStatusViewSchema.safeParse(failed.body).success, true);
  assert.match(failed.body.rows[0].text, /settings/);
});

test("status reports non-repository and missing-remote project failures", async (t) => {
  const notRepo = await startService({
    resolved: { ok: false, reason: "not-a-repo" },
  });
  t.after(() => notRepo.close());
  assert.match(
    (await req(notRepo.base, `/status?directory=${DIR}`)).body.rows[0].text,
    /not a Git repository/,
  );

  const noRemote = await startService({
    resolved: { ok: false, reason: "no-remote" },
  });
  t.after(() => noRemote.close());
  assert.match(
    (await req(noRemote.base, `/status?directory=${DIR}`)).body.rows[0].text,
    /No Git repository remote/,
  );

  const noDir = await startService();
  t.after(() => noDir.close());
  assert.match(
    (await req(noDir.base, "/status")).body.rows[0].text,
    /No project open/,
  );
});

test("status returns merge requests, caches, refreshes and hides secrets", async (t) => {
  const svc = await startService();
  t.after(() => svc.close());

  const first = await req(
    svc.base,
    `/status?directory=${DIR}&sessionId=ses-1&locale=pt-BR`,
  );
  assert.equal(first.status, 200);
  assert.equal(guestStatusViewSchema.safeParse(first.body).success, true);
  assert.equal(first.body.rows.length, 1);
  assert.equal(first.body.rows[0].id, "mr-12");
  assert.equal(first.body.summary, "1 open · desenvolvimento/app");
  assert.equal(svc.fetchCalls.length, 1);
  const calledUrl = new URL(svc.fetchCalls[0] ?? "");
  assert.equal(calledUrl.origin, "https://gitlab.wefor.com.br");
  assert.equal(
    calledUrl.pathname,
    "/api/v4/projects/desenvolvimento%2Fapp/merge_requests",
  );
  assert.equal(calledUrl.searchParams.get("state"), "opened");
  assert.ok(!first.text.includes(PAT));
  assert.ok(!first.text.includes(SERVICE_TOKEN));

  const cached = await req(svc.base, `/status?directory=${DIR}`);
  assert.equal(cached.status, 200);
  assert.equal(svc.fetchCalls.length, 1);

  svc.advance(10_001);
  await req(svc.base, `/status?directory=${DIR}`);
  assert.equal(svc.fetchCalls.length, 2);

  const refresh = await req(svc.base, `/status?directory=${DIR}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "refresh" }),
  });
  assert.equal(refresh.status, 200);
  assert.deepEqual(refresh.body, { ok: true });
  await req(svc.base, `/status?directory=${DIR}`);
  assert.equal(svc.fetchCalls.length, 3);
});

test("status maps GitLab errors to notes and validates POST bodies", async (t) => {
  const unauthorized = await startService({
    fetchImpl: (async () =>
      new Response('{"message":"401 Unauthorized"}', {
        status: 401,
      })) as typeof fetch,
  });
  t.after(() => unauthorized.close());
  const refused = await req(unauthorized.base, `/status?directory=${DIR}`);
  assert.equal(refused.status, 200);
  assert.equal(guestStatusViewSchema.safeParse(refused.body).success, true);
  assert.match(refused.body.rows[0].text, /Invalid or expired token/);
  assert.ok(!refused.text.includes(PAT));
  assert.ok(!refused.text.includes("401 Unauthorized"));

  const svc = await startService();
  t.after(() => svc.close());
  assert.equal(
    (await req(svc.base, "/status", { method: "POST", body: "not json" }))
      .status,
    400,
  );
  const unknown = await req(svc.base, "/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "nope" }),
  });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.message, /Unknown action/);
  assert.equal(
    (
      await req(
        svc.base,
        "/status",
        { method: "POST", body: JSON.stringify({ id: "refresh" }) },
        false,
      )
    ).status,
    401,
  );
});

test("panel /mrs endpoint returns structured merge requests and failures", async (t) => {
  const svc = await startService();
  t.after(() => svc.close());

  const panel = await req(svc.base, `/mrs?directory=${DIR}`);
  assert.equal(panel.status, 200);
  assert.equal(panel.body.ok, true);
  assert.equal(panel.body.scope, "current");
  assert.equal(panel.body.checked, 1);
  assert.equal(panel.body.total, 1);
  assert.deepEqual(panel.body.warnings, []);
  assert.equal(panel.body.projects.length, 1);
  assert.equal(panel.body.projects[0].project, "desenvolvimento/app");
  assert.deepEqual(panel.body.projects[0].directories, ["C:\\Projetos\\app"]);
  assert.equal(panel.body.projects[0].total, 1);
  assert.equal(panel.body.projects[0].mrs.length, 1);
  assert.equal(panel.body.projects[0].mrs[0].iid, 12);
  assert.equal(panel.body.projects[0].mrs[0].title, "Fix login");
  assert.equal(panel.body.projects[0].mrs[0].source_branch, "feature/login");
  assert.equal(panel.body.projects[0].mrs[0].target_branch, "main");
  assert.equal(panel.body.projects[0].mrs[0].draft, false);
  assert.ok(!panel.text.includes(PAT));
  assert.ok(!panel.text.includes(SERVICE_TOKEN));

  const cached = await req(svc.base, `/status?directory=${DIR}`);
  assert.equal(cached.status, 200);
  assert.equal(svc.fetchCalls.length, 1);

  assert.equal((await req(svc.base, "/mrs", { method: "POST" })).status, 405);
  assert.equal((await req(svc.base, "/mrs", {}, false)).status, 401);
});

test("panel /mrs reports configuration and API failures", async (t) => {
  const config = await startService({
    settings: { host: "gitlab.wefor.com.br", token: "" },
  });
  t.after(() => config.close());
  const noToken = await req(config.base, `/mrs?directory=${DIR}`);
  assert.equal(noToken.status, 200);
  assert.equal(noToken.body.ok, false);
  assert.equal(noToken.body.kind, "config");
  assert.match(noToken.body.message, /Configure the host/);

  const failing = await startService({
    fetchImpl: (async () =>
      new Response("oops", { status: 500 })) as typeof fetch,
  });
  t.after(() => failing.close());
  const serverError = await req(failing.base, `/mrs?directory=${DIR}`);
  assert.equal(serverError.status, 200);
  assert.equal(serverError.body.ok, false);
  assert.equal(serverError.body.kind, "error");
  assert.match(serverError.body.message, /GitLab answered HTTP 500/);
});

test("parseDisplayConfig defaults to recent sessions and validates options", () => {
  assert.deepEqual(parseDisplayConfig({}), {
    scope: "recent",
    recentHours: 24,
    recentWindowMs: 24 * 60 * 60 * 1000,
  });
  assert.deepEqual(parseDisplayConfig({ "display-scope": "running" }), {
    scope: "running",
    recentHours: 24,
    recentWindowMs: 24 * 60 * 60 * 1000,
  });
  assert.deepEqual(parseDisplayConfig({ "display-scope": "all", "display-recent-hours": "72" }), {
    scope: "all",
    recentHours: 72,
    recentWindowMs: 72 * 60 * 60 * 1000,
  });
  assert.deepEqual(parseDisplayConfig({ "display-scope": "current", "display-recent-hours": "7" }), {
    scope: "current",
    recentHours: 24,
    recentWindowMs: 24 * 60 * 60 * 1000,
  });
  assert.equal(parseDisplayConfig({ "display-scope": "bogus" }).scope, "recent");
});

test("multi-project display resolves scopes, dedupes projects and serves panel and status", async (t) => {
  const scopeCalls: Array<{ scope: string; recentMs: number }> = [];
  const fetchCalls: string[] = [];
  const resolveProject = async (directory: string | null | undefined): Promise<ProjectResolution> => {
    if (directory === "C:\\Projetos\\a" || directory === "C:\\Projetos\\a-wt") {
      return { ok: true, host: "gitlab.wefor.com.br", project: "desenvolvimento/a", remote: "origin" };
    }
    if (directory === "C:\\Projetos\\b") {
      return { ok: true, host: "gitlab.wefor.com.br", project: "grupo/b", remote: "origin" };
    }
    if (directory === "C:\\Projetos\\gh") {
      return { ok: true, host: "github.com", project: "desenvolvimento/a", remote: "origin" };
    }
    return { ok: false, reason: "not-a-repo" };
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    fetchCalls.push(url.toString());
    const match = /\/projects\/([^/]+)\/merge_requests/.exec(url.pathname);
    const project = decodeURIComponent(match?.[1] ?? "");
    const rows =
      project === "desenvolvimento/a"
        ? [
            { iid: 1, title: "A one", web_url: "https://gitlab.wefor.com.br/desenvolvimento/a/-/merge_requests/1", source_branch: "feat/1", target_branch: "main", draft: false, author: { username: "otagamo" }, updated_at: "2026-12-21T10:00:00Z" },
            { iid: 2, title: "A two", web_url: "https://gitlab.wefor.com.br/desenvolvimento/a/-/merge_requests/2", source_branch: "feat/2", target_branch: "main", draft: false, author: { username: "otagamo" }, updated_at: "2026-12-21T11:00:00Z" },
          ]
        : project === "grupo/b"
          ? [
              { iid: 5, title: "B five", web_url: "https://gitlab.wefor.com.br/grupo/b/-/merge_requests/5", source_branch: "feat/5", target_branch: "main", draft: false, author: { username: "otagamo" }, updated_at: "2026-12-21T12:00:00Z" },
            ]
          : [];
    return new Response(JSON.stringify(rows), { status: 200, headers: { "x-total": String(rows.length) } });
  }) as typeof fetch;

  const svc = await startService({
    settings: {
      "display-scope": "recent",
      "display-recent-hours": "72",
      "notify-scope": "off",
    },
    fetchImpl,
    resolveProject,
    getDisplayDirectories: async (scope, recentMs) => {
      scopeCalls.push({ scope, recentMs });
      return [
        "C:\\Projetos\\a-wt",
        "C:\\Projetos\\a",
        "C:\\Projetos\\b",
        "C:\\Projetos\\gh",
        "C:\\Projetos\\notgit",
      ];
    },
  });
  t.after(() => svc.close());

  const panel = await req(svc.base, "/mrs");
  assert.equal(panel.status, 200);
  assert.equal(panel.body.ok, true);
  assert.equal(panel.body.scope, "recent");
  assert.equal(panel.body.checked, 2);
  assert.equal(panel.body.total, 3);
  assert.deepEqual(panel.body.warnings, []);
  assert.deepEqual(panel.body.projects.map((group: { project: string }) => group.project), [
    "desenvolvimento/a",
    "grupo/b",
  ]);
  assert.equal(panel.body.projects[0].mrs.length, 2);
  assert.deepEqual(panel.body.projects[0].directories, ["C:\\Projetos\\a-wt", "C:\\Projetos\\a"]);
  assert.deepEqual(panel.body.projects[1].directories, ["C:\\Projetos\\b"]);
  assert.equal(panel.body.projects[1].mrs[0].iid, 5);
  assert.deepEqual(scopeCalls, [{ scope: "recent", recentMs: 72 * 60 * 60 * 1000 }]);
  assert.equal(fetchCalls.length, 2);
  assert.ok(!panel.text.includes(PAT));
  assert.ok(!panel.text.includes(SERVICE_TOKEN));

  const status = await req(svc.base, `/status?directory=${DIR}`);
  assert.equal(status.status, 200);
  assert.equal(guestStatusViewSchema.safeParse(status.body).success, true);
  assert.equal(status.body.summary, "3 open · 2 projects");
  const lines = status.body.rows.filter((row: { kind: string }) => row.kind === "line");
  assert.equal(lines.length, 3);
  assert.equal(lines[0].label, "!5 · b");
  assert.equal(lines[1].label, "!2 · a");
  assert.equal(fetchCalls.length, 2);

  svc.advance(10_001);
  await req(svc.base, "/mrs");
  assert.equal(fetchCalls.length, 2);

  const running = await startService({
    settings: { "display-scope": "running", "notify-scope": "off" },
    fetchImpl,
    resolveProject,
    getDisplayDirectories: async (scope, recentMs) => {
      scopeCalls.push({ scope, recentMs });
      return ["C:\\Projetos\\b"];
    },
  });
  t.after(() => running.close());
  const runningPanel = await req(running.base, `/mrs?directory=${DIR}`);
  assert.equal(runningPanel.body.ok, true);
  assert.equal(runningPanel.body.scope, "running");
  assert.equal(runningPanel.body.checked, 1);
  assert.deepEqual(runningPanel.body.projects.map((group: { project: string }) => group.project), ["grupo/b"]);
  assert.deepEqual(scopeCalls.at(-1), { scope: "running", recentMs: 24 * 60 * 60 * 1000 });
});

test("multi-project display reports partial failures and falls back to the current project", async (t) => {
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const project = decodeURIComponent(/\/projects\/([^/]+)\/merge_requests/.exec(url.pathname)?.[1] ?? "");
    if (project === "desenvolvimento/broken") return new Response("oops", { status: 500 });
    return new Response(
      JSON.stringify([
        { iid: 3, title: "OK", web_url: "https://gitlab.wefor.com.br/desenvolvimento/ok/-/merge_requests/3", source_branch: "feat/3", target_branch: "main", draft: false, author: { username: "otagamo" } },
      ]),
      { status: 200, headers: { "x-total": "1" } },
    );
  }) as typeof fetch;
  const resolveProject = async (directory: string | null | undefined): Promise<ProjectResolution> => {
    if (directory === "C:\\Projetos\\broken") return { ok: true, host: "gitlab.wefor.com.br", project: "desenvolvimento/broken", remote: "origin" };
    if (directory === "C:\\Projetos\\ok") return { ok: true, host: "gitlab.wefor.com.br", project: "desenvolvimento/ok", remote: "origin" };
    if (directory === "C:\\Projetos\\app") return { ok: true, host: "gitlab.wefor.com.br", project: "desenvolvimento/app", remote: "origin" };
    return { ok: false, reason: "not-a-repo" };
  };

  const partial = await startService({
    settings: { "display-scope": "all", "notify-scope": "off" },
    fetchImpl,
    resolveProject,
    getDisplayDirectories: async () => ["C:\\Projetos\\broken", "C:\\Projetos\\ok"],
  });
  t.after(() => partial.close());
  const panel = await req(partial.base, "/mrs");
  assert.equal(panel.body.ok, true);
  assert.equal(panel.body.scope, "all");
  assert.equal(panel.body.checked, 2);
  assert.equal(panel.body.projects.length, 1);
  assert.equal(panel.body.projects[0].project, "desenvolvimento/ok");
  assert.equal(panel.body.warnings.length, 1);
  assert.match(panel.body.warnings[0], /desenvolvimento\/broken: GitLab answered HTTP 500/);
  const status = await req(partial.base, `/status?directory=${DIR}`);
  assert.equal(guestStatusViewSchema.safeParse(status.body).success, true);
  assert.ok(status.body.rows.some((row: { kind: string; id?: string }) => row.kind === "note" && row.id === "warning-0"));

  const allFail = await startService({
    settings: { "display-scope": "all", "notify-scope": "off" },
    fetchImpl: (async () => new Response("oops", { status: 500 })) as typeof fetch,
    resolveProject,
    getDisplayDirectories: async () => ["C:\\Projetos\\broken"],
  });
  t.after(() => allFail.close());
  const failed = await req(allFail.base, "/mrs");
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.kind, "error");
  assert.match(failed.body.message, /GitLab answered HTTP 500/);

  const offline = await startService({
    settings: { "display-scope": "recent", "notify-scope": "off" },
    fetchImpl,
    resolveProject,
    getDisplayDirectories: async () => {
      throw new Error("OpenCode offline");
    },
  });
  t.after(() => offline.close());
  const fallback = await req(offline.base, `/mrs?directory=${DIR}`);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.checked, 1);
  assert.equal(fallback.body.projects[0].project, "desenvolvimento/app");
  assert.match(fallback.body.warnings[0], /Could not list projects from OpenCode: OpenCode offline/);

  const empty = await startService({
    settings: { "display-scope": "all", "notify-scope": "off" },
    fetchImpl,
    resolveProject,
    getDisplayDirectories: async () => ["C:\\Projetos\\notgit"],
  });
  t.after(() => empty.close());
  const none = await req(empty.base, "/mrs");
  assert.equal(none.body.ok, true);
  assert.equal(none.body.checked, 0);
  assert.deepEqual(none.body.projects, []);
  assert.equal(none.body.total, 0);
});

test("watch check baselines projects silently and notifies only new merge requests", async (t) => {
  const store = createMemoryWatchStateStore();
  const sent: Array<{ title: string; body?: string; tag?: string; showWhenFocused?: boolean }> = [];
  const urls: string[] = [];
  const bodyFor = (iids: number[]) =>
    iids.map((iid) => ({
      iid,
      title: `Change ${iid}`,
      web_url: `https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/${iid}`,
      source_branch: `feature/${iid}`,
      target_branch: "main",
      draft: false,
      author: { username: "otagamo" },
    }));
  const queue: unknown[][] = [bodyFor([10]), bodyFor([10, 11]), bodyFor([10, 11])];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const next = queue.shift() ?? bodyFor([10, 11]);
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { "x-total": String(next.length) },
    });
  }) as typeof fetch;
  const svc = await startService({
    fetchImpl,
    stateStore: store,
    notify: async (input) => {
      sent.push(input);
      return { delivered: true };
    },
    getWatchDirectories: async () => ["C:\\Projetos\\app"],
  });
  t.after(() => svc.close());

  const baseline = await req(svc.base, "/check", { method: "POST" });
  assert.equal(baseline.status, 200);
  assert.equal(baseline.body.ok, true);
  assert.equal(baseline.body.ran, true);
  assert.equal(baseline.body.watched, 1);
  assert.equal(baseline.body.baselined, 1);
  assert.deepEqual(baseline.body.newMergeRequests, []);
  assert.equal(sent.length, 0);
  assert.match(urls[0]!, /order_by=created_at/);
  assert.match(urls[0]!, /per_page=20/);
  const firstState = Object.values(store.snapshot().projects)[0];
  assert.equal(firstState?.lastIid, 10);

  const changed = await req(svc.base, "/check", { method: "POST" });
  assert.equal(changed.body.baselined, 0);
  assert.equal(changed.body.newMergeRequests.length, 1);
  assert.equal(changed.body.newMergeRequests[0].iid, 11);
  assert.equal(changed.body.notifications.length, 1);
  assert.equal(changed.body.notifications[0].delivered, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.title, "New merge request !11 in desenvolvimento/app");
  assert.equal(sent[0]?.showWhenFocused, true);
  assert.match(sent[0]?.tag ?? "", /gitlab-mr:desenvolvimento\/app/);
  assert.equal(Object.values(store.snapshot().projects)[0]?.lastIid, 11);
  assert.ok(!changed.text.includes(PAT));

  const quiet = await req(svc.base, "/check", { method: "POST" });
  assert.equal(quiet.body.newMergeRequests.length, 0);
  assert.equal(sent.length, 1);

  assert.equal((await req(svc.base, "/check", {}, false)).status, 401);
  assert.equal((await req(svc.base, "/check")).status, 405);
});

test("watch check skips off, missing configuration and reports API failures", async (t) => {
  const off = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "notify-scope": "off" },
    stateStore: createMemoryWatchStateStore(),
    getWatchDirectories: async () => ["C:\\Projetos\\app"],
  });
  t.after(() => off.close());
  const offResult = await req(off.base, "/check", { method: "POST" });
  assert.equal(offResult.body.ok, true);
  assert.equal(offResult.body.ran, false);
  assert.equal(offResult.body.reason, "off");

  const unconfigured = await startService({
    settings: { host: "gitlab.wefor.com.br", token: "" },
    stateStore: createMemoryWatchStateStore(),
    getWatchDirectories: async () => ["C:\\Projetos\\app"],
  });
  t.after(() => unconfigured.close());
  const unconfiguredResult = await req(unconfigured.base, "/check", { method: "POST" });
  assert.equal(unconfiguredResult.body.ok, false);
  assert.equal(unconfiguredResult.body.ran, false);
  assert.equal(unconfiguredResult.body.reason, "not-configured");

  const broken = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "notify-scope": "running" },
    stateStore: createMemoryWatchStateStore(),
    getWatchDirectories: async () => ["C:\\Projetos\\app"],
    fetchImpl: (async () => new Response("oops", { status: 500 })) as typeof fetch,
  });
  t.after(() => broken.close());
  const failed = await req(broken.base, "/check", { method: "POST" });
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.watched, 1);
  assert.equal(failed.body.errors.length, 1);
  assert.match(failed.body.errors[0], /GitLab answered HTTP 500/);

  const noDirs = await startService({
    stateStore: createMemoryWatchStateStore(),
    getWatchDirectories: async () => {
      throw new Error("OpenCode offline");
    },
  });
  t.after(() => noDirs.close());
  const noDirsResult = await req(noDirs.base, "/check", { method: "POST" });
  assert.equal(noDirsResult.body.ok, false);
  assert.match(noDirsResult.body.errors[0], /OpenCode offline/);
});

test("keepRunning watcher polls on start and again when the interval is due", async (t) => {
  const key = "gitlab.wefor.com.br\ndesenvolvimento/app";
  const store = createMemoryWatchStateStore({
    version: 1,
    projects: { [key]: { lastIid: 0, project: "desenvolvimento/app" } },
  });
  let fetches = 0;
  const sent: string[] = [];
  const fetchImpl = (async () => {
    fetches += 1;
    return new Response(
      JSON.stringify([
        {
          iid: 12,
          title: "Fix login",
          web_url: "https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/12",
          source_branch: "feature/login",
          target_branch: "main",
          draft: false,
          author: { username: "otagamo" },
        },
      ]),
      { status: 200, headers: { "x-total": "1" } },
    );
  }) as typeof fetch;
  const svc = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "notify-interval": "1" },
    fetchImpl,
    stateStore: store,
    notify: async (input) => {
      sent.push(input.title);
      return { delivered: true };
    },
    getWatchDirectories: async () => ["C:\\Projetos\\app"],
    watchHeartbeatMs: 10,
  });
  t.after(() => svc.close());

  svc.service.startWatching();
  const waitFor = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 1_000;
    while (!check() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(check(), "condition not reached before timeout");
  };
  await waitFor(() => sent.length === 1 && fetches === 1);
  assert.equal(sent[0], "New merge request !12 in desenvolvimento/app");
  assert.equal(Object.values(store.snapshot().projects)[0]?.lastIid, 12);

  svc.advance(60_000);
  await waitFor(() => fetches === 2);
  assert.equal(sent.length, 1);
  svc.service.stopWatching();
  const stoppedAt = fetches;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(fetches, stoppedAt);
});

test("panel /settings reads public settings and saves through the host callback", async (t) => {
  const patches: Array<{ id: string; value: string; secret: boolean }> = [];
  const origins: Array<string | undefined> = [];
  const svc = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "display-scope": "recent" },
    writeHostSetting: async (patch, origin) => {
      patches.push(patch);
      origins.push(origin);
      return {
        settings: {
          host: "gitlab.wefor.com.br",
          "display-scope": patch.id === "display-scope" ? patch.value : "recent",
        },
        secretsSet: ["token"],
      };
    },
  });
  t.after(() => svc.close());

  const current = await req(svc.base, "/settings");
  assert.equal(current.status, 200);
  assert.equal(current.body.ok, true);
  assert.equal(current.body.tokenConfigured, true);
  assert.equal(current.body.settings["display-scope"], "recent");
  assert.ok(!current.text.includes(PAT));
  assert.ok(!("token" in current.body.settings));

  const saved = await req(svc.base, "/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "display-scope",
      value: "all",
      secret: false,
      origin: "http://127.0.0.1:57123",
    }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.settings["display-scope"], "all");
  assert.deepEqual(saved.body.secretsSet, ["token"]);
  assert.deepEqual(patches[0], { id: "display-scope", value: "all", secret: false });
  assert.equal(origins[0], "http://127.0.0.1:57123");
  assert.ok(!saved.text.includes(PAT));

  const token = await req(svc.base, "/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "token", value: "new-secret", secret: false }),
  });
  assert.equal(token.status, 200);
  assert.deepEqual(patches[1], { id: "token", value: "new-secret", secret: true });
  assert.ok(!token.text.includes("new-secret"));

  const invalid = await req(svc.base, "/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "unknown", value: "x", secret: false }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.ok, false);
  assert.equal((await req(svc.base, "/settings", { method: "POST", body: "not json" })).status, 400);
  assert.equal((await req(svc.base, "/settings", {}, false)).status, 401);
  assert.equal((await req(svc.base, "/settings", { method: "PUT" })).status, 405);

  const broken = await startService({
    writeHostSetting: async () => {
      throw new Error("Host settings endpoint is unavailable.");
    },
  });
  t.after(() => broken.close());
  const failed = await req(broken.base, "/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "host", value: "gitlab.com", secret: false }),
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.ok, false);
  assert.match(failed.body.message, /unavailable/);
});

test("settings proxy restricts panel origins and never echoes secret error text", async (t) => {
  const origins: Array<string | undefined> = [];
  const svc = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "display-scope": "current" },
    writeHostSetting: async (patch, origin) => {
      origins.push(origin);
      if (patch.value === "explode") {
        throw new Error(`host failed with ${PAT} ${SERVICE_TOKEN}`);
      }
      return { settings: { host: "gitlab.wefor.com.br", "display-scope": patch.value } };
    },
  });
  t.after(() => svc.close());

  const save = (value: string, origin?: string) =>
    req(svc.base, "/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "display-scope",
        value,
        secret: false,
        ...(origin ? { origin } : {}),
      }),
    });

  const loopback = await save("all", "http://127.0.0.1:57123");
  assert.equal(loopback.status, 200);
  assert.equal(origins[0], "http://127.0.0.1:57123");
  await save("all", "http://localhost:57123");
  assert.equal(origins[1], "http://localhost:57123");
  await save("all", "https://remote.example");
  assert.equal(origins[2], "https://remote.example");
  await save("all", "http://evil.example");
  assert.equal(origins[3], undefined);
  await save("all", "http://192.168.1.10:57123");
  assert.equal(origins[4], undefined);
  await save("all", "https://user:pass@remote.example");
  assert.equal(origins[5], undefined);
  await save("all", "https://remote.example/path");
  assert.equal(origins[6], undefined);

  const failed = await save("explode", "http://127.0.0.1:57123");
  assert.equal(failed.status, 502);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.message, "Could not save the setting.");
  assert.ok(!failed.text.includes(PAT));
  assert.ok(!failed.text.includes(SERVICE_TOKEN));
});

test("logger keeps only error kinds and never logs tokens", async (t) => {
  const logs: string[] = [];
  const svcToken = "svc-secret-logger-token";
  const fetchImpl = (async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/project")) throw new Error(`boom ${PAT} ${svcToken}`);
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  const svc = await startService({
    settings: { host: "gitlab.wefor.com.br", token: PAT, "notify-scope": "all" },
    fetchImpl,
    logger: (line) => logs.push(line),
    stateStore: createMemoryWatchStateStore(),
    env: { OPENCHAMBER_OPENCODE_URL: "http://127.0.0.1:9", OPENCHAMBER_SERVICE_TOKEN: svcToken },
  });
  t.after(() => svc.close());
  const checked = await req(svc.base, "/check", { method: "POST" });
  assert.equal(checked.status, 200);
  assert.ok(logs.length >= 1);
  for (const line of logs) {
    assert.ok(!line.includes(PAT));
    assert.ok(!line.includes(svcToken));
    assert.ok(!line.includes("boom"));
  }
});

test("normalizeHost accepts bare hosts and rejects insecure or malformed values", () => {
  assert.equal(normalizeHost("gitlab.com"), "gitlab.com");
  assert.equal(
    normalizeHost("https://GitLab.WeFor.com.br/"),
    "gitlab.wefor.com.br",
  );
  assert.equal(
    normalizeHost("gitlab.wefor.com.br:8443"),
    "gitlab.wefor.com.br:8443",
  );
  assert.equal(normalizeHost("http://gitlab.wefor.com.br"), null);
  assert.equal(normalizeHost("https://user:pass@gitlab.com"), null);
  assert.equal(normalizeHost("https://gitlab.com/sub"), null);
  assert.equal(normalizeHost(""), null);
});
