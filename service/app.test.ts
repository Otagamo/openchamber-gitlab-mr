import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import {
  createStatusService,
  normalizeHost,
  type StatusServiceOptions,
} from "./app.ts";
import type { ProjectResolution } from "./git-remote.ts";

const SERVICE_TOKEN = "service-secret-token";
const PAT = "pat-secret-token";

type TestServiceOptions = Partial<StatusServiceOptions> & {
  settings?: Record<string, string>;
  resolved?: ProjectResolution;
};

async function startService(options: TestServiceOptions = {}) {
  let now = 1_000_000;
  const fetchCalls: string[] = [];
  const settings = options.settings ?? {
    host: "gitlab.wefor.com.br",
    token: PAT,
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
  });

  const server: Server = createServer(service.handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const base = `http://127.0.0.1:${address.port}`;

  return {
    base,
    fetchCalls,
    advance: (ms: number) => {
      now += ms;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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
  assert.equal(panel.body.project, "desenvolvimento/app");
  assert.equal(panel.body.total, 1);
  assert.equal(panel.body.mrs.length, 1);
  assert.equal(panel.body.mrs[0].iid, 12);
  assert.equal(panel.body.mrs[0].title, "Fix login");
  assert.equal(panel.body.mrs[0].source_branch, "feature/login");
  assert.equal(panel.body.mrs[0].target_branch, "main");
  assert.equal(panel.body.mrs[0].draft, false);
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
