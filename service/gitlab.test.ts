import assert from 'node:assert/strict';
import test from 'node:test';
import { listMergeRequests } from './gitlab.ts';

function mockFetch(
  responder: (url: string, init?: RequestInit) => Response | Promise<Response>,
  capture?: { url?: string; init?: RequestInit },
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (capture) {
      capture.url = url;
      capture.init = init;
    }
    return responder(url, init);
  }) as typeof fetch;
}

const token = 'pat-secret-token';

test('listMergeRequests calls the project endpoint with encoded path and headers', async () => {
  const capture: { url?: string; init?: RequestInit } = {};
  const fetchImpl = mockFetch(
    () =>
      new Response(
        JSON.stringify([
          {
            iid: 12,
            title: ' Fix login ',
            web_url: 'https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/12',
            source_branch: 'feature/login',
            target_branch: 'main',
            draft: true,
            author: { username: 'otagamo' },
            updated_at: '2026-12-21T12:00:00Z',
            description: 'ignored big field',
          },
          {
            iid: 4,
            title: 'cred url',
            web_url: 'https://user:pass@gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/4',
            source_branch: 'x',
            target_branch: 'main',
          },
          {
            iid: 9,
            title: 'Other',
            web_url: 'https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/9',
            work_in_progress: true,
            author: { name: 'Fulano' },
          },
          { iid: 'bad', title: 'dropped' },
          { iid: 3, title: 'bad url', web_url: 'javascript:alert(1)' },
        ]),
        { status: 200, headers: { 'x-total': '12' } },
      ),
    capture,
  );

  const result = await listMergeRequests({
    fetchImpl,
    host: 'gitlab.wefor.com.br',
    token,
    project: 'desenvolvimento/app',
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.total, 12);
  assert.equal(result.mrs.length, 2);
  assert.deepEqual(result.mrs[0], {
    iid: 12,
    title: 'Fix login',
    web_url: 'https://gitlab.wefor.com.br/desenvolvimento/app/-/merge_requests/12',
    source_branch: 'feature/login',
    target_branch: 'main',
    draft: true,
    author: 'otagamo',
    updated_at: '2026-12-21T12:00:00Z',
  });
  assert.equal(result.mrs[1]?.draft, true);
  assert.equal(result.mrs[1]?.author, 'Fulano');

  const url = new URL(capture.url ?? '');
  assert.equal(url.host, 'gitlab.wefor.com.br');
  assert.equal(url.pathname, '/api/v4/projects/desenvolvimento%2Fapp/merge_requests');
  assert.equal(url.searchParams.get('state'), 'opened');
  assert.equal(url.searchParams.get('scope'), 'all');
  assert.equal(url.searchParams.get('order_by'), 'updated_at');
  assert.equal(url.searchParams.get('sort'), 'desc');
  assert.equal(url.searchParams.get('per_page'), '15');
  const headers = capture.init?.headers as Record<string, string>;
  assert.equal(headers['PRIVATE-TOKEN'], token);
  assert.equal(capture.init?.redirect, 'error');
  assert.ok(capture.init?.signal instanceof AbortSignal);
});

test('listMergeRequests maps HTTP failures without leaking the token', async () => {
  const cases: Array<[number, string, string | null]> = [
    [401, 'unauthorized', null],
    [403, 'forbidden', null],
    [404, 'not-found', null],
    [429, 'rate-limit', null],
    [500, 'server', null],
    [418, 'server', null],
  ];
  for (const [status, kind] of cases) {
    const result = await listMergeRequests({
      fetchImpl: mockFetch(() => new Response('{"message":"nope"}', { status })),
      host: 'gitlab.com',
      token,
      project: 'group/proj',
    });
    assert.equal(result.ok, false);
    if (result.ok) continue;
    assert.equal(result.kind, kind);
    assert.equal(result.status, status);
    assert.ok(!result.message.includes(token));
  }
});

test('listMergeRequests handles invalid JSON, non-array and network failures', async () => {
  const invalidJson = await listMergeRequests({
    fetchImpl: mockFetch(() => new Response('not json', { status: 200 })),
    host: 'gitlab.com',
    token,
    project: 'group/proj',
  });
  assert.equal(invalidJson.ok, false);
  if (!invalidJson.ok) assert.equal(invalidJson.kind, 'invalid-response');

  const nonArray = await listMergeRequests({
    fetchImpl: mockFetch(() => new Response('{"message":"nope"}', { status: 200 })),
    host: 'gitlab.com',
    token,
    project: 'group/proj',
  });
  assert.equal(nonArray.ok, false);
  if (!nonArray.ok) assert.equal(nonArray.kind, 'invalid-response');

  const timeout = await listMergeRequests({
    fetchImpl: mockFetch(() => {
      throw new DOMException('timeout', 'TimeoutError');
    }),
    host: 'gitlab.com',
    token,
    project: 'group/proj',
  });
  assert.equal(timeout.ok, false);
  if (!timeout.ok) {
    assert.equal(timeout.kind, 'network');
    assert.match(timeout.message, /Timed out while querying GitLab/);
  }

  const offline = await listMergeRequests({
    fetchImpl: mockFetch(() => {
      throw new Error('ECONNREFUSED');
    }),
    host: 'gitlab.com',
    token,
    project: 'group/proj',
  });
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.equal(offline.kind, 'network');
});
