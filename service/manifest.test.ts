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
      service?: { entry?: string; runtime?: string };
      settings?: Array<{ fields?: Array<{ id?: string; secret?: boolean }> }>;
    };
  };
  assert.equal(manifest.contributes?.panel?.id, 'gitlab-mr');
  assert.equal(manifest.contributes?.panel?.icon, 'git-pull-request');
  assert.equal(manifest.contributes?.panel?.entry, 'panel/index.html');
  assert.equal(manifest.contributes?.statusSection?.source?.path, '/status');
  assert.equal(manifest.contributes?.statusSection?.requiresProject, true);
  assert.equal(manifest.contributes?.service?.entry, 'service/main.js');
  assert.equal(manifest.contributes?.service?.runtime, 'host');
  const fields = manifest.contributes?.settings?.[0]?.fields ?? [];
  assert.deepEqual(fields.map((field) => field.id), ['host', 'token']);
  assert.equal(fields[1]?.secret, true);
});
