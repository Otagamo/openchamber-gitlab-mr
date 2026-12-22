import assert from 'node:assert/strict';
import test from 'node:test';
import { SETTINGS_DEFAULTS, SETTINGS_SECTIONS, publicSettingsSnapshot, settingValue } from './settings-schema.ts';

test('settings schema mirrors the manifest ids, defaults and select options', () => {
  const ids = SETTINGS_SECTIONS.flatMap((section) => section.fields.map((field) => field.id));
  assert.deepEqual(ids, [
    'host',
    'token',
    'display-scope',
    'display-recent-hours',
    'notify-scope',
    'notify-interval',
  ]);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(SETTINGS_DEFAULTS, {
    host: 'gitlab.com',
    'display-scope': 'recent',
    'display-recent-hours': '24',
    'notify-scope': 'all',
    'notify-interval': '2',
  });
  for (const section of SETTINGS_SECTIONS) {
    for (const field of section.fields) {
      if (field.kind !== 'select') continue;
      const values = field.options?.map((option) => option.value) ?? [];
      assert.ok(field.default && values.includes(field.default), `${field.id} default must be an option`);
    }
  }
  const secret = SETTINGS_SECTIONS[0]!.fields.find((field) => field.id === 'token');
  assert.equal(secret?.kind, 'secret');
  assert.equal(secret?.default, undefined);
});

test('settingValue uses snapshot values over defaults', () => {
  const field = SETTINGS_SECTIONS[1]!.fields[0]!;
  assert.equal(settingValue({}, field), 'recent');
  assert.equal(settingValue({ 'display-scope': 'all' }, field), 'all');
});

test('publicSettingsSnapshot removes secret fields and ignores inherited values', () => {
  const proto = { host: 'inherited.example' };
  const source = Object.create(proto) as Record<string, string>;
  source['display-scope'] = 'all';
  source.token = 'pat-secret';
  source.extra = 'ignored';
  const snapshot = publicSettingsSnapshot(source);
  assert.deepEqual(snapshot, { 'display-scope': 'all' });
  assert.ok(!('token' in snapshot));
  assert.deepEqual(publicSettingsSnapshot(null), {});
  assert.deepEqual(publicSettingsSnapshot('token'), {});
});
