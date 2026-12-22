import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BODY_MAX,
  TAG_MAX,
  TITLE_MAX,
  buildNotifications,
  createFileWatchStateStore,
  createMemoryWatchStateStore,
  emptyWatchState,
  parseWatchConfig,
} from './notifications.ts';

const mr = (iid: number, title = `Change ${iid}`) => ({
  iid,
  title,
  web_url: `https://gitlab.com/g/pl/-/merge_requests/${iid}`,
  source_branch: `feature/${iid}`,
  target_branch: 'main',
});

test('parseWatchConfig picks defaults and valid choices', () => {
  assert.deepEqual(parseWatchConfig({}), { scope: 'all', intervalMs: 120_000 });
  assert.deepEqual(parseWatchConfig({ 'notify-scope': 'running', 'notify-interval': '5' }), {
    scope: 'running',
    intervalMs: 300_000,
  });
  assert.deepEqual(parseWatchConfig({ 'notify-scope': 'off' }), { scope: 'off', intervalMs: 120_000 });
  assert.deepEqual(parseWatchConfig({ 'notify-scope': 'weird', 'notify-interval': '3' }), {
    scope: 'all',
    intervalMs: 120_000,
  });
  assert.deepEqual(parseWatchConfig({ 'notify-interval': '10' }), { scope: 'all', intervalMs: 600_000 });
});

test('buildNotifications groups by project and caps a cycle at five alerts', () => {
  const single = buildNotifications([{ project: 'group/app', mrs: [mr(12, 'Fix login')] }]);
  assert.deepEqual(single, [
    {
      title: 'New merge request !12 in group/app',
      body: '!12 Fix login',
      tag: 'gitlab-mr:group/app',
    },
  ]);

  const many = buildNotifications([
    { project: 'g/a', mrs: [mr(1), mr(2)] },
    { project: 'g/b', mrs: [mr(3)] },
    { project: 'g/c', mrs: [] },
    { project: 'g/d', mrs: [mr(4)] },
    { project: 'g/e', mrs: [mr(5)] },
    { project: 'g/f', mrs: [mr(6)] },
    { project: 'g/z', mrs: [mr(7)] },
  ]);
  assert.equal(many.length, 5);
  assert.equal(many[0]?.title, '2 new merge requests in g/a');
  assert.equal(many[1]?.title, 'New merge request !3 in g/b');
  assert.equal(many[4]?.title, '2 new merge requests in 2 more projects');
  assert.equal(many[4]?.tag, 'gitlab-mr:more');
  assert.match(many[4]?.body ?? '', /g\/f: !6 Change 6.*g\/z: !7 Change 7/);

  const fifth = buildNotifications([
    { project: 'g/a', mrs: [mr(1)] },
    { project: 'g/b', mrs: [mr(2)] },
    { project: 'g/c', mrs: [mr(3)] },
    { project: 'g/d', mrs: [mr(4)] },
    { project: 'g/e', mrs: [mr(5)] },
  ]);
  assert.equal(fifth.length, 5);
  assert.equal(fifth[4]?.title, 'New merge request !5 in g/e');
  assert.equal(fifth[4]?.tag, 'gitlab-mr:g/e');
});

test('buildNotifications clips long fields to host limits', () => {
  const [message] = buildNotifications([
    {
      project: `group/${'p'.repeat(200)}`,
      mrs: [mr(1, `T ${'x'.repeat(600)}`), mr(2, `U ${'y'.repeat(600)}`)],
    },
  ]);
  assert.ok(message);
  assert.ok(message.title.length <= TITLE_MAX);
  assert.ok(message.body.length <= BODY_MAX);
  assert.ok(message.tag.length <= TAG_MAX);
  assert.ok(message.title.endsWith('…'));
});

test('file watch state store round-trips, sanitizes and tolerates corruption', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gitlab-mr-watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'watch-state.json');
  const store = createFileWatchStateStore(file);

  assert.deepEqual(await store.load(), emptyWatchState());
  const state = {
    version: 1 as const,
    projects: { 'gitlab.com\ng/p': { lastIid: 12, project: 'g/p' } },
  };
  await store.save(state);
  assert.deepEqual(await store.load(), state);
  assert.match(await readFile(file, 'utf8'), /"lastIid":12/);

  await writeFile(file, JSON.stringify({
    version: 1,
    projects: {
      good: { lastIid: 3, project: 'g/ok' },
      bad: { lastIid: -1, project: 'g/bad' },
      missing: { lastIid: 1 },
    },
  }));
  assert.deepEqual(await store.load(), {
    version: 1,
    projects: { good: { lastIid: 3, project: 'g/ok' } },
  });

  await writeFile(file, '{not json');
  assert.deepEqual(await store.load(), emptyWatchState());
});

test('memory watch state store isolates snapshots', async () => {
  const store = createMemoryWatchStateStore();
  await store.save({
    version: 1,
    projects: { k: { lastIid: 7, project: 'g/p' } },
  });
  const snapshot = store.snapshot();
  snapshot.projects.k!.lastIid = 99;
  assert.equal((await store.load()).projects.k?.lastIid, 7);
});
