import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractActiveSessionIds,
  extractOpenCodeDirectories,
  parseOpenCodeSessions,
  readOpenCodeActiveDirectories,
  readOpenCodeProjectDirectories,
  readOpenCodeRecentDirectories,
} from './opencode.ts';

const ENV = {
  OPENCHAMBER_OPENCODE_URL: 'http://127.0.0.1:9999/',
  OPENCHAMBER_SERVICE_TOKEN: 'svc-token',
};

function lastPath(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, '');
}

test('extractOpenCodeDirectories finds project canonical paths', () => {
  const payload = [
    { id: 'p1', canonical: '/repo/a', vcs: 'git' },
    { id: 'p2', canonical: 'C:\\repo\\b', vcs: 'git' },
    { id: 'p3', canonical: 'relative/nope' },
    { id: 'p4', canonical: '/repo/a' },
  ];
  const normalized = extractOpenCodeDirectories(payload).map((dir) => dir.replace(/\\/g, '/').toLowerCase());
  assert.ok(normalized.some((dir) => dir.endsWith('/repo/a')));
  assert.ok(normalized.some((dir) => dir.endsWith('/repo/b')));
  assert.equal(normalized.filter((dir) => dir.endsWith('/repo/a')).length, 1);
  assert.ok(!normalized.some((dir) => dir.includes('relative/nope')));
});

test('parseOpenCodeSessions reads wrapped lists, direct records and timestamps', () => {
  const fromList = parseOpenCodeSessions({
    data: [
      {
        id: 'ses_1',
        location: { directory: '/repo/a' },
        time: { created: 1_000, updated: 1_700_000_000_000 },
        archived: false,
      },
      {
        id: 'ses_2',
        location: { directory: '/repo/a' },
        time: { archived: 1_700_000_000_000, updated: 1_700_000_000_000 },
      },
      { id: 'ses_3', directory: '/repo/b', updated_at: '2026-12-21T12:00:00Z' },
      { id: 'ses_4', directory: 'not-absolute' },
    ],
  });
  assert.equal(fromList.length, 3);
  assert.match(fromList[0]!.directory.replace(/\\/g, '/').toLowerCase(), /\/repo\/a$/);
  assert.equal(fromList[0]?.updatedAt, 1_700_000_000_000);
  assert.equal(fromList[1]?.archived, true);
  assert.equal(fromList[2]?.updatedAt, Date.parse('2026-12-21T12:00:00Z'));

  const detail = parseOpenCodeSessions({
    id: 'ses_9',
    projectID: 'p',
    location: { directory: 'C:\\repo\\z' },
    time: { created: 1_700_000_000, updated: 1_700_000_100 },
  });
  assert.equal(detail.length, 1);
  assert.match(detail[0]!.directory.replace(/\\/g, '/').toLowerCase(), /\/repo\/z$/);
  assert.equal(detail[0]?.updatedAt, 1_700_000_100_000);

  const seconds = parseOpenCodeSessions({ data: [{ id: 'ses_s', directory: '/repo/s', time: { updated: 1_700_000_000 } }] });
  assert.equal(seconds[0]?.updatedAt, 1_700_000_000_000);
});

test('extractActiveSessionIds handles map and list payloads', () => {
  assert.deepEqual(
    extractActiveSessionIds({
      data: {
        ses_a: { type: 'running' },
        ses_b: { type: 'idle' },
        ses_c: {},
      },
    }),
    ['ses_a', 'ses_c'],
  );
  assert.deepEqual(extractActiveSessionIds([{ id: 'ses_d', type: 'running' }, 'ses_e']), ['ses_d', 'ses_e']);
  assert.deepEqual(extractActiveSessionIds({ data: { id: 'ses_f' } }), ['ses_f']);
  assert.deepEqual(extractActiveSessionIds({ data: [] }), []);
  assert.deepEqual(extractActiveSessionIds(null), []);
});

test('readOpenCodeProjectDirectories calls /api/project with the service bearer', async () => {
  const calls: Array<{ url: string; auth: string | null; accept: string | null; redirect: RequestRedirect | undefined }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      auth: headers.get('authorization'),
      accept: headers.get('accept'),
      redirect: init?.redirect,
    });
    return new Response(JSON.stringify([{ id: 'p', canonical: '/repo/a' }, { id: 'q', canonical: '/repo/b' }]), {
      status: 200,
    });
  }) as typeof fetch;

  const dirs = await readOpenCodeProjectDirectories(ENV, fetchImpl);
  assert.equal(dirs.length, 2);
  assert.equal(lastPath(calls[0]!.url), '/api/project');
  assert.equal(calls[0]?.auth, 'Bearer svc-token');
  assert.equal(calls[0]?.accept, 'application/json');
  assert.equal(calls[0]?.redirect, 'error');
});

test('readOpenCodeRecentDirectories filters by window, ignores archived sessions and sorts newest first', async () => {
  const now = Date.parse('2026-12-21T18:00:00Z');
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'old',
            location: { directory: '/repo/old' },
            time: { updated: now - 25 * 60 * 60 * 1000 },
          },
          {
            id: 'new',
            location: { directory: '/repo/new' },
            time: { updated: now - 10 * 60 * 1000 },
          },
          {
            id: 'mid',
            location: { directory: '/repo/mid' },
            time: { updated: now - 2 * 60 * 60 * 1000 },
          },
          {
            id: 'newer-duplicate',
            location: { directory: '/repo/new' },
            time: { updated: now - 5 * 60 * 1000 },
          },
          {
            id: 'archived',
            location: { directory: '/repo/archived' },
            time: { updated: now - 60 * 1000, archived: now - 30 * 1000 },
          },
          { id: 'no-time', location: { directory: '/repo/no-time' } },
          { id: 'not-dir', location: { directory: 'relative' }, time: { updated: now } },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const dirs = await readOpenCodeRecentDirectories(ENV, fetchImpl, now, 24 * 60 * 60 * 1000);
  assert.equal(lastPath(urls[0]!), '/api/session?limit=500');
  assert.deepEqual(
    dirs.map((dir) => dir.replace(/\\/g, '/').split('/').pop()),
    ['new', 'mid'],
  );
});

test('readOpenCodeActiveDirectories resolves running session details and ignores idle ids', async () => {
  const urls: string[] = [];
  const now = Date.parse('2026-12-21T18:00:00Z');
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const path = lastPath(String(input));
    urls.push(path);
    if (path === '/api/session/active') {
      return new Response(
        JSON.stringify({
          data: {
            ses_a: { type: 'running' },
            ses_b: { type: 'idle' },
            ses_c: { type: 'running' },
          },
        }),
        { status: 200 },
      );
    }
    if (path === '/api/session/ses_a') {
      return new Response(
        JSON.stringify({ id: 'ses_a', location: { directory: '/repo/a' }, time: { updated: now - 1000 } }),
        { status: 200 },
      );
    }
    if (path === '/api/session/ses_c') {
      return new Response(
        JSON.stringify({ id: 'ses_c', location: { directory: '/repo/c' }, time: { updated: now } }),
        { status: 200 },
      );
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;

  const dirs = await readOpenCodeActiveDirectories(ENV, fetchImpl);
  assert.deepEqual(urls.sort(), ['/api/session/active', '/api/session/ses_a', '/api/session/ses_c']);
  assert.deepEqual(
    dirs.map((dir) => dir.replace(/\\/g, '/').split('/').pop()),
    ['c', 'a'],
  );
});

test('OpenCode readers fail explicitly without env or on bad answers', async () => {
  await assert.rejects(
    readOpenCodeProjectDirectories({}, (async () => new Response('[]')) as typeof fetch),
    /unavailable/,
  );
  await assert.rejects(
    readOpenCodeProjectDirectories(
      ENV,
      (async () => new Response('nope', { status: 403 })) as typeof fetch,
    ),
    /HTTP 403/,
  );
  await assert.rejects(
    readOpenCodeProjectDirectories(ENV, (async () => new Response('{bad', { status: 200 })) as typeof fetch),
    /invalid JSON/,
  );

  const activeFetch = (async (input: RequestInfo | URL) =>
    lastPath(String(input)) === '/api/session/active'
      ? new Response(JSON.stringify({ data: { ses_a: { type: 'running' } } }), { status: 200 })
      : new Response('fail', { status: 500 })) as typeof fetch;
  await assert.rejects(readOpenCodeActiveDirectories(ENV, activeFetch), /HTTP 500/);

  const badJson = (async () => new Response('{bad', { status: 200 })) as typeof fetch;
  await assert.rejects(readOpenCodeProjectDirectories(ENV, badJson), /invalid JSON/);
  await assert.rejects(readOpenCodeRecentDirectories(ENV, badJson, Date.now(), 1000), /invalid JSON/);
});
