import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractOpenCodeDirectories,
  readOpenCodeDirectories,
} from './opencode.ts';

test('extractOpenCodeDirectories finds project and session directories', () => {
  const payload = {
    projects: [
      { id: 'p1', worktree: '/repo/a' },
      { id: 'p2', path: '/repo/a' },
      { id: 'p3', nested: { directory: '/repo/b' } },
      { id: 'p4', name: 'not a path', path: 'relative/path', url: 'https://example.com' },
    ],
    sessions: [{ id: 's1', directory: '/repo/b/sub' }],
  };
  const dirs = extractOpenCodeDirectories(payload);
  const normalized = dirs.map((dir) => dir.replace(/\\/g, '/').toLowerCase());
  assert.ok(normalized.some((dir) => dir.endsWith('/repo/a')));
  assert.ok(normalized.some((dir) => dir.endsWith('/repo/b')));
  assert.ok(normalized.some((dir) => dir.endsWith('/repo/b/sub')));
  assert.ok(!normalized.some((dir) => dir.includes('relative/path')));
  assert.ok(!normalized.some((dir) => dir.includes('example.com')));
  const aCount = normalized.filter((dir) => dir.endsWith('/repo/a')).length;
  assert.equal(aCount, 1);
});

test('readOpenCodeDirectories calls the right route with the service bearer', async () => {
  const calls: Array<{ url: string; auth: string | null; accept: string | null }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      auth: headers.get('authorization'),
      accept: headers.get('accept'),
    });
    return new Response(JSON.stringify([{ worktree: '/repo/a' }]), { status: 200 });
  }) as typeof fetch;

  const env = {
    OPENCHAMBER_OPENCODE_URL: 'http://127.0.0.1:9999/',
    OPENCHAMBER_SERVICE_TOKEN: 'svc-token',
  };
  const all = await readOpenCodeDirectories('all', env, fetchImpl);
  assert.equal(all.length, 1);
  assert.match(all[0]!.replace(/\\/g, '/'), /\/repo\/a$/);
  await readOpenCodeDirectories('running', env, fetchImpl);
  assert.equal(calls[0]?.url, 'http://127.0.0.1:9999/api/project');
  assert.equal(calls[1]?.url, 'http://127.0.0.1:9999/api/session/active');
  assert.equal(calls[0]?.auth, 'Bearer svc-token');
  assert.equal(calls[0]?.accept, 'application/json');
});

test('readOpenCodeDirectories fails explicitly without env or on bad answers', async () => {
  await assert.rejects(
    readOpenCodeDirectories('all', {}, (async () => new Response('[]')) as typeof fetch),
    /unavailable/,
  );
  const env = {
    OPENCHAMBER_OPENCODE_URL: 'http://127.0.0.1:9999',
    OPENCHAMBER_SERVICE_TOKEN: 'svc-token',
  };
  await assert.rejects(
    readOpenCodeDirectories('all', env, (async () => new Response('nope', { status: 403 })) as typeof fetch),
    /HTTP 403/,
  );
  await assert.rejects(
    readOpenCodeDirectories('all', env, (async () => new Response('{bad', { status: 200 })) as typeof fetch),
    /invalid JSON/,
  );
});
