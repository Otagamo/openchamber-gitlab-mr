import assert from 'node:assert/strict';
import test from 'node:test';
import { guestStatusViewSchema } from '@openchamber/sdk/schemas';
import type { MergeRequest } from './gitlab.ts';
import { buildStatusView, statusViewLimits } from './status-view.ts';

function mr(iid: number, overrides: Partial<MergeRequest> = {}): MergeRequest {
  return {
    iid,
    title: `Fix login ${iid}`,
    web_url: `https://gitlab.com/group/proj/-/merge_requests/${iid}`,
    source_branch: `feature/${iid}`,
    target_branch: 'main',
    draft: false,
    author: 'otagamo',
    updated_at: '2026-12-21T12:00:00Z',
    ...overrides,
  };
}

test('ok view lists merge requests, draft state and summary', () => {
  const view = buildStatusView({
    kind: 'ok',
    scope: 'current',
    projects: [
      { project: 'group/proj', mrs: [mr(12, { draft: true, title: 'WIP: fix login' }), mr(7)], total: 2 },
    ],
  });
  assert.equal(guestStatusViewSchema.safeParse(view).success, true);
  assert.equal(view.rows.length, 2);
  const first = view.rows[0];
  assert.equal(first.kind, 'line');
  if (first.kind !== 'line') return;
  assert.equal(first.id, 'mr-12');
  assert.equal(first.label, '!12 · feature/12');
  assert.equal(first.dot, 'muted');
  assert.deepEqual(first.badge, { label: 'Draft', tone: 'warning' });
  assert.equal(first.content?.kind, 'chips');
  if (first.content?.kind === 'chips') {
    assert.equal(first.content.chips[0]?.url, 'https://gitlab.com/group/proj/-/merge_requests/12');
    assert.equal(first.content.chips[0]?.label, 'WIP: fix login');
  }
  assert.equal(view.summary, '2 open · group/proj');
  assert.deepEqual(view.controls, [{ kind: 'button', id: 'refresh', label: 'Refresh' }]);
});

test('ok view shows an empty note when there are no merge requests', () => {
  const view = buildStatusView({
    kind: 'ok',
    scope: 'current',
    projects: [{ project: 'group/proj', mrs: [], total: 0 }],
  });
  assert.equal(guestStatusViewSchema.safeParse(view).success, true);
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0]?.kind, 'note');
  assert.match(view.rows[0]?.kind === 'note' ? view.rows[0].text : '', /No open merge requests in this project/);
  assert.equal(view.summary, '0 open · group/proj');
});

test('ok view caps rows at 16 and reports hidden merge requests', () => {
  const mrs = Array.from({ length: 15 }, (_, index) => mr(index + 1));
  const view = buildStatusView({
    kind: 'ok',
    scope: 'current',
    projects: [{ project: 'group/proj', mrs, total: 42 }],
  });
  assert.equal(guestStatusViewSchema.safeParse(view).success, true);
  assert.equal(view.rows.length, 16);
  const last = view.rows[15];
  assert.equal(last.kind, 'note');
  if (last.kind === 'note') assert.match(last.text, /\+27 more open merge requests/);
});

test('ok view truncates long text to schema limits', () => {
  const longTitle = 'T'.repeat(400);
  const view = buildStatusView({
    kind: 'ok',
    scope: 'current',
    projects: [
      {
        project: 'group/'.repeat(20),
        mrs: [mr(1, { title: longTitle, source_branch: 'b'.repeat(100), author: 'a'.repeat(100) })],
        total: 1,
      },
    ],
  });
  assert.equal(guestStatusViewSchema.safeParse(view).success, true);
  const row = view.rows[0];
  if (row?.kind !== 'line') return;
  assert.ok(row.label.length <= statusViewLimits.LABEL_MAX);
  assert.ok((row.tooltip ?? '').length <= statusViewLimits.TOOLTIP_MAX);
  if (row.content?.kind === 'chips') {
    assert.ok((row.content.chips[0]?.label ?? '').length <= statusViewLimits.LABEL_MAX);
  }
  assert.ok((view.summary ?? '').length <= statusViewLimits.SUMMARY_MAX);
});

test('multi-project view sorts by update, tags projects and keeps row ids unique', () => {
  const view = buildStatusView({
    kind: 'ok',
    scope: 'recent',
    checked: 2,
    warnings: ['group/b: GitLab rate-limited requests.'],
    projects: [
      {
        project: 'group/alpha',
        mrs: [mr(1, { updated_at: '2026-12-20T10:00:00Z' })],
        total: 1,
      },
      {
        project: 'group/workplanner-beta',
        mrs: [mr(2, { updated_at: '2026-12-21T10:00:00Z' })],
        total: 3,
      },
    ],
  });
  assert.equal(guestStatusViewSchema.safeParse(view).success, true);
  assert.equal(view.summary, '4 open · 2 projects');
  const lines = view.rows.filter((row) => row.kind === 'line');
  assert.equal(lines.length, 2);
  assert.match(lines[0]!.label, /^!2 · workplanner-beta$/);
  assert.match(lines[0]!.id, /^mr-2-/);
  assert.match(lines[1]!.label, /^!1 · alpha$/);
  assert.notEqual(lines[0]!.id, lines[1]!.id);
  assert.match(lines[0]!.tooltip ?? '', /^group\/workplanner-beta — /);
  const notes = view.rows.filter((row) => row.kind === 'note');
  assert.ok(notes.some((row) => row.id === 'more' && /\+2 more open/.test(row.text)));
  assert.ok(notes.some((row) => row.id === 'warning-0' && /rate-limited/.test(row.text)));
});

test('multi-project empty notes follow the configured scope', () => {
  const emptyProjects = buildStatusView({ kind: 'ok', scope: 'running', projects: [], checked: 0 });
  assert.equal(guestStatusViewSchema.safeParse(emptyProjects).success, true);
  assert.equal(emptyProjects.rows[0]?.kind, 'note');
  if (emptyProjects.rows[0]?.kind === 'note') {
    assert.equal(emptyProjects.rows[0].text, 'No GitLab projects with running sessions.');
  }
  assert.equal(emptyProjects.summary, '0 open · running sessions');

  const emptySelected = buildStatusView({
    kind: 'ok',
    scope: 'recent',
    checked: 2,
    projects: [
      { project: 'g/a', mrs: [], total: 0 },
      { project: 'g/b', mrs: [], total: 0 },
    ],
  });
  assert.equal(emptySelected.rows[0]?.kind, 'note');
  if (emptySelected.rows[0]?.kind === 'note') {
    assert.equal(emptySelected.rows[0].text, 'No open merge requests in the selected projects.');
  }
});

test('config and error views are valid schema notes with a refresh control', () => {
  for (const input of [
    { kind: 'config' as const, message: 'Configure the token.' },
    { kind: 'error' as const, message: 'Invalid token.', tone: 'warning' as const },
    { kind: 'error' as const, message: 'GitLab answered HTTP 502.', tone: 'error' as const },
  ]) {
    const view = buildStatusView(input);
    assert.equal(guestStatusViewSchema.safeParse(view).success, true);
    assert.equal(view.rows.length, 1);
    assert.equal(view.rows[0]?.kind, 'note');
    assert.equal(view.controls?.[0]?.id, 'refresh');
  }
});
