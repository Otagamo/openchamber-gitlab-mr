import assert from 'node:assert/strict';
import test from 'node:test';
import { directoryKey, pickSessionTarget, type SessionCandidate } from './session-target.ts';

const session = (overrides: Partial<SessionCandidate>): SessionCandidate => ({
  id: 'ses',
  title: 'Session',
  parentId: null,
  archivedAt: null,
  updatedAt: 100,
  activity: 'idle',
  ...overrides,
});

test('directoryKey normalizes Windows paths, slashes and case', () => {
  assert.equal(directoryKey('C:\\Projetos\\Github\\App\\'), 'c:/projetos/github/app');
  assert.equal(directoryKey('c:/projetos//github/app/'), 'c:/projetos/github/app');
  assert.equal(directoryKey(' /repo/a '), '/repo/a');
});

test('pickSessionTarget prefers the most recent active root session', () => {
  const target = pickSessionTarget([
    session({ id: 'idle-new', title: 'Idle newer', updatedAt: 500, activity: 'idle' }),
    session({ id: 'running-old', title: 'Running old', updatedAt: 200, activity: 'running' }),
    session({ id: 'waiting-new', title: 'Waiting new', updatedAt: 300, activity: 'waiting-permission' }),
    session({ id: 'retrying', title: 'Retrying', updatedAt: 250, activity: 'retrying' }),
  ]);
  assert.deepEqual(target, { id: 'waiting-new', title: 'Waiting new', active: true });
});

test('pickSessionTarget falls back to latest root session and ignores subagents/archived', () => {
  const target = pickSessionTarget([
    session({ id: 'archived', title: 'Archived', updatedAt: 999, archivedAt: 1, activity: 'running' }),
    session({ id: 'subagent', title: 'Subagent', updatedAt: 998, parentId: 'root', activity: 'running' }),
    session({ id: 'root-old', title: 'Root old', updatedAt: 100 }),
    session({ id: 'root-new', title: 'Root new', updatedAt: 200 }),
  ]);
  assert.deepEqual(target, { id: 'root-new', title: 'Root new', active: false });
});

test('pickSessionTarget uses subagents only when no root session exists', () => {
  const target = pickSessionTarget([
    session({ id: 'sub', title: 'Sub', updatedAt: 42, parentId: 'missing-root', activity: 'running' }),
  ]);
  assert.deepEqual(target, { id: 'sub', title: 'Sub', active: true });
});

test('pickSessionTarget handles empty, blank titles and unknown activity', () => {
  assert.equal(pickSessionTarget([]), null);
  assert.deepEqual(pickSessionTarget([session({ id: 'x', title: '  ', activity: 'unknown' })]), {
    id: 'x',
    title: 'Session',
    active: false,
  });
});
