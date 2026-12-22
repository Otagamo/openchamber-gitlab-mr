import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseManifestJson } from '@openchamber/sdk/schemas';

test('package.json manifest parses with the installed OpenChamber SDK', () => {
  const json = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  const result = parseManifestJson(JSON.parse(json) && json);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const manifest = result.manifest as {
    contributes?: {
      panel?: { id?: string; name?: string; icon?: string; entry?: string };
      statusSection?: { source?: { path?: string }; requiresProject?: boolean; title?: string };
      service?: { entry?: string; runtime?: string; provides?: string[]; keepRunning?: boolean };
      capabilities?: string[];
      settings?: Array<{
        title?: string;
        fields?: Array<{
          id?: string;
          secret?: boolean;
          type?: string;
          default?: string;
          options?: Array<{ value?: string; label?: string }>;
        }>;
      }>;
    };
  };
  assert.equal(manifest.contributes?.panel?.id, 'gitlab-mr');
  assert.equal(manifest.contributes?.panel?.icon, 'git-pull-request');
  assert.equal(manifest.contributes?.panel?.entry, 'panel/index.html');
  assert.equal(manifest.contributes?.statusSection?.source?.path, '/status');
  assert.equal(manifest.contributes?.statusSection?.requiresProject, true);
  assert.equal(manifest.contributes?.service?.entry, 'service/main.js');
  assert.equal(manifest.contributes?.service?.runtime, 'host');
  assert.deepEqual(manifest.contributes?.service?.provides, ['opencode']);
  assert.equal(manifest.contributes?.service?.keepRunning, true);
  assert.deepEqual(manifest.contributes?.capabilities, ['notify', 'sessions']);
  const fields = manifest.contributes?.settings?.[0]?.fields ?? [];
  assert.deepEqual(fields.map((field) => field.id), ['host', 'token']);
  assert.equal(fields[1]?.secret, true);

  const display = manifest.contributes?.settings?.[1];
  assert.equal(display?.title, 'Merge requests');
  const displayFields = display?.fields ?? [];
  assert.deepEqual(displayFields.map((field) => field.id), ['display-scope', 'display-recent-hours']);
  assert.equal(displayFields[0]?.type, 'select');
  assert.equal(displayFields[0]?.default, 'recent');
  assert.deepEqual(displayFields[0]?.options?.map((option) => option.value), [
    'current',
    'running',
    'recent',
    'all',
  ]);
  assert.equal(displayFields[1]?.type, 'select');
  assert.equal(displayFields[1]?.default, '24');
  assert.deepEqual(displayFields[1]?.options?.map((option) => option.value), ['1', '24', '72', '168']);

  const notifications = manifest.contributes?.settings?.[2];
  assert.equal(notifications?.title, 'Notifications');
  const watchFields = notifications?.fields ?? [];
  assert.deepEqual(watchFields.map((field) => field.id), ['notify-scope', 'notify-interval']);
  assert.equal(watchFields[0]?.type, 'select');
  assert.equal(watchFields[0]?.default, 'all');
  assert.deepEqual(watchFields[0]?.options?.map((option) => option.value), ['all', 'running', 'off']);
  assert.equal(watchFields[1]?.type, 'select');
  assert.equal(watchFields[1]?.default, '2');
  assert.deepEqual(watchFields[1]?.options?.map((option) => option.value), ['1', '2', '5', '10']);
});
