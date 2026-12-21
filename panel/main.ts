import { connectHost, HostRequestError } from '@openchamber/sdk';
import type { GuestStatusView, GuestStatusTone } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBadge,
  mountBanner,
  mountButton,
  mountList,
  mountSpinner,
  type BadgeHandle,
  type BannerHandle,
  type BannerTone,
  type ButtonHandle,
  type ListHandle,
  type ListItem,
  type SpinnerHandle,
  type Tone,
} from '@openchamber/sdk/ui';

const host = connectHost();
const root = document.querySelector('#root') as HTMLElement;

let mounted = false;
let directory: string | null | undefined = undefined;
let locale = 'en';
let loadSeq = 0;

let title: HTMLDivElement;
let badgeRoot: HTMLDivElement;
let countBadge: BadgeHandle | null = null;
let summary: HTMLDivElement;
let notice: HTMLDivElement;
let listRoot: HTMLDivElement;
let spinnerRoot: HTMLDivElement;
let refreshButton: ButtonHandle;
let list: ListHandle;
let banner: BannerHandle | null = null;
let spinner: SpinnerHandle | null = null;
const urls = new Map<string, string>();

function badgeTone(tone: GuestStatusTone | undefined): Tone | undefined {
  switch (tone) {
    case 'accent':
      return 'primary';
    case 'muted':
    case 'default':
      return 'neutral';
    case 'success':
    case 'warning':
    case 'error':
    case 'info':
      return tone;
    default:
      return undefined;
  }
}

function bannerTone(tone: 'muted' | 'info' | 'warning' | 'error' | undefined): BannerTone {
  if (tone === 'error' || tone === 'warning') return tone;
  return 'info';
}

function clearBanner(): void {
  banner?.dispose();
  banner = null;
  notice.replaceChildren();
}

function showBanner(tone: BannerTone, heading: string, body?: string): void {
  clearBanner();
  banner = mountBanner(notice, { tone, title: heading, body });
}

function setLoading(loading: boolean): void {
  spinner?.dispose();
  spinner = null;
  if (loading) spinner = mountSpinner(spinnerRoot, { label: 'Carregando merge requests' });
  refreshButton.update({ loading });
}

function setCountBadge(count: number | null): void {
  countBadge?.dispose();
  countBadge = null;
  badgeRoot.replaceChildren();
  if (count != null && count > 0) {
    countBadge = mountBadge(badgeRoot, { label: String(Math.min(999, count)), tone: 'info' });
  }
}

function buildUi(): void {
  const header = document.createElement('div');
  header.className = 'head';
  const heading = document.createElement('div');
  heading.className = 'heading';
  title = document.createElement('div');
  title.className = 'title';
  title.textContent = 'GitLab MRs';
  badgeRoot = document.createElement('div');
  badgeRoot.className = 'count';
  heading.append(title, badgeRoot);
  const buttonRoot = document.createElement('div');
  refreshButton = mountButton(buttonRoot, {
    label: 'Atualizar',
    variant: 'outline',
    size: 'sm',
    onClick: () => {
      void (async () => {
        try {
          await host.serviceRequest({
            method: 'POST',
            path: '/status',
            ...(directory ? { query: { directory } } : {}),
            body: JSON.stringify({ id: 'refresh' }),
          });
        } catch {
          // The following read reports an unavailable service.
        }
        await load(false);
      })();
    },
  });
  header.append(heading, buttonRoot);

  summary = document.createElement('div');
  summary.className = 'summary';

  const body = document.createElement('div');
  body.className = 'body';
  notice = document.createElement('div');
  spinnerRoot = document.createElement('div');
  listRoot = document.createElement('div');
  body.append(notice, spinnerRoot, listRoot);
  root.append(header, summary, body);

  list = mountList(listRoot, {
    items: [],
    ariaLabel: 'Merge requests',
    onSelect: (id) => {
      const url = urls.get(id);
      if (url) void host.openUrl(url);
    },
  });

  window.setInterval(() => {
    if (directory && !document.hidden) void load(false);
  }, 10_000);
}

function render(view: GuestStatusView): void {
  clearBanner();
  summary.textContent = view.summary ?? '';

  const notes = view.rows.filter(
    (row): row is Extract<GuestStatusView['rows'][number], { kind: 'note' }> => row.kind === 'note',
  );
  if (notes.length > 0) {
    const first = notes[0];
    if (first) showBanner(bannerTone(first.tone), notes.map((note) => note.text).join(' '));
  }

  urls.clear();
  const items: ListItem[] = [];
  for (const row of view.rows) {
    if (row.kind !== 'line') continue;
    const chip = row.content?.kind === 'chips' ? row.content.chips[0] : undefined;
    if (chip?.url) urls.set(row.id, chip.url);
    items.push({
      id: row.id,
      title: row.label,
      ...(chip?.label ? { subtitle: chip.label } : row.tooltip ? { subtitle: row.tooltip } : {}),
      ...(row.badge ? { badge: { label: row.badge.label, ...(row.badge.tone ? { tone: badgeTone(row.badge.tone) } : {}) } } : {}),
    });
  }
  list.update({ items });

  const match = /^(\d+)\b/.exec(view.summary ?? '');
  const count = match ? Number(match[1]) : items.length;
  setCountBadge(count);
  void host.setBadge(count > 0 ? Math.min(999, count) : null).catch(() => {});
}

async function load(clearCache: boolean): Promise<void> {
  const current = ++loadSeq;
  clearBanner();
  if (!directory) {
    summary.textContent = '';
    showBanner('info', 'Sem projeto aberto.', 'Abra uma sessão com um projeto Git.');
    list?.update({ items: [] });
    setCountBadge(null);
    void host.setBadge(null).catch(() => {});
    return;
  }
  setLoading(true);
  try {
    if (clearCache) {
      await host.serviceRequest({
        method: 'POST',
        path: '/status',
        query: { directory },
        body: JSON.stringify({ id: 'refresh' }),
      });
    }
    const result = await host.serviceRequest({
      method: 'GET',
      path: '/status',
      query: { directory, locale },
    });
    if (current !== loadSeq) return;
    if (result.status !== 200 || typeof result.body !== 'string') {
      throw new Error(`O serviço respondeu HTTP ${result.status}.`);
    }
    render(JSON.parse(result.body) as GuestStatusView);
  } catch (error) {
    if (current !== loadSeq) return;
    const message =
      error instanceof HostRequestError
        ? error.code === 'NO_SERVICE'
          ? 'Permita o serviço local em Settings → Extensions.'
          : `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    summary.textContent = '';
    showBanner('error', 'Não foi possível ler os merge requests.', message);
    list?.update({ items: [] });
    setCountBadge(null);
    void host.setBadge(null).catch(() => {});
  } finally {
    if (current === loadSeq) setLoading(false);
  }
}

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  if (typeof ctx.locale === 'string' && ctx.locale) locale = ctx.locale;
  if (!mounted) {
    mounted = true;
    buildUi();
  }
  if (ctx.directory !== directory) {
    directory = ctx.directory;
    void load(false);
  }
});
