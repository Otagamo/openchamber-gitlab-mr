export type SettingsOption = { value: string; label: string };

export type SettingsFieldDef = {
  id: string;
  label: string;
  kind: 'text' | 'secret' | 'select';
  options?: SettingsOption[];
  placeholder?: string;
  default?: string;
};

export type SettingsSectionDef = {
  title: string;
  fields: SettingsFieldDef[];
};

export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    title: 'GitLab',
    fields: [
      { id: 'host', label: 'GitLab host', kind: 'text', default: 'gitlab.com', placeholder: 'gitlab.com' },
      { id: 'token', label: 'Access token (read_api)', kind: 'secret', placeholder: 'Leave blank to keep current token' },
    ],
  },
  {
    title: 'Merge requests',
    fields: [
      {
        id: 'display-scope',
        label: 'Projects shown',
        kind: 'select',
        default: 'recent',
        options: [
          { value: 'current', label: 'Current project only' },
          { value: 'running', label: 'Projects with running sessions' },
          { value: 'recent', label: 'Projects with recent sessions' },
          { value: 'all', label: 'All registered projects' },
        ],
      },
      {
        id: 'display-recent-hours',
        label: 'Recent session window',
        kind: 'select',
        default: '24',
        options: [
          { value: '1', label: 'Last hour' },
          { value: '24', label: 'Last 24 hours' },
          { value: '72', label: 'Last 3 days' },
          { value: '168', label: 'Last 7 days' },
        ],
      },
    ],
  },
  {
    title: 'Notifications',
    fields: [
      {
        id: 'notify-scope',
        label: 'Projects to watch',
        kind: 'select',
        default: 'all',
        options: [
          { value: 'all', label: 'All registered projects' },
          { value: 'running', label: 'Projects with running sessions' },
          { value: 'off', label: 'Off' },
        ],
      },
      {
        id: 'notify-interval',
        label: 'Check interval',
        kind: 'select',
        default: '2',
        options: [
          { value: '1', label: 'Every minute' },
          { value: '2', label: 'Every 2 minutes' },
          { value: '5', label: 'Every 5 minutes' },
          { value: '10', label: 'Every 10 minutes' },
        ],
      },
    ],
  },
];

export const SETTINGS_DEFAULTS: Record<string, string> = Object.fromEntries(
  SETTINGS_SECTIONS.flatMap((section) => section.fields)
    .filter((field) => field.default != null)
    .map((field) => [field.id, field.default!]),
);

export function settingValue(
  snapshot: Record<string, string>,
  field: SettingsFieldDef,
): string {
  return snapshot[field.id] ?? SETTINGS_DEFAULTS[field.id] ?? '';
}

/** Keep only non-secret setting ids; a secret field must never live in panel state. */
export function publicSettingsSnapshot(source: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source || typeof source !== 'object') return out;
  const record = source as Record<string, unknown>;
  for (const section of SETTINGS_SECTIONS) {
    for (const field of section.fields) {
      if (field.kind === 'secret') continue;
      if (!Object.hasOwn(record, field.id)) continue;
      const value = record[field.id];
      if (typeof value === 'string' && value) out[field.id] = value;
    }
  }
  return out;
}
