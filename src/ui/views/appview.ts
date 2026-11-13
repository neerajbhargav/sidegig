// App viewer for the browser sidebar (and the drawer for "drawer" apps).
// Frames live in one container that is never moved in the DOM (moving an
// iframe reloads it), so chats stay alive while you switch apps. Frames you
// haven't looked at for 30 minutes are unloaded to free memory, unless the app
// keeps running (messengers by default; a switch per app in settings).
import { ext } from '../../shared/api.ts';
import { updateSettings } from '../../shared/storage.ts';
import type { AppEntry } from '../../shared/types.ts';
import { h, iconButton, appFavicon } from '../dom.ts';
import { type Ctx, send } from '../ctx.ts';
import { NO_FRAME } from '../../shared/catalog.ts';
import { keepsRunning } from '../../shared/defaults.ts';
import { accountIndex, withAccount } from '../../shared/google.ts';
import { isRestricted } from '../../shared/rules.ts';

const SLEEP_MS = 30 * 60_000;
const frames = new Map<string, { el: HTMLIFrameElement; lastShown: number; ready: boolean }>();
let alive = new Set<string>();
export const framesHost = h('div', { class: 'frames', hidden: true });

// While an app's page loads, a quiet splash in sidegig's own colours (its icon,
// its name, a thin moving line) instead of a blank white frame.
const splash = h('div', { class: 'frame-splash', hidden: true, role: 'status' });
framesHost.append(splash);
let splashFor = '';
function showSplash(app: AppEntry) {
  const f = frames.get(app.id);
  splashFor = app.id;
  if (!f || f.ready) {
    splash.hidden = true;
    return;
  }
  splash.replaceChildren(appFavicon(app, 'fav splash-icon'), h('span', { class: 'splash-name' }, `Opening ${app.name}`), h('span', { class: 'splash-bar', 'aria-hidden': 'true' }));
  splash.classList.remove('out');
  splash.hidden = false;
}
function frameReady(id: string) {
  const f = frames.get(id);
  if (!f || f.ready) return;
  f.ready = true;
  if (splashFor !== id || splash.hidden) return;
  splash.classList.add('out');
  setTimeout(() => splash.classList.contains('out') && (splash.hidden = true), 180);
}

/** Frames that have said hello (the frame helper runs inside them), by app id. */
const greeted = new Set<string>();
/** Apps whose frame still shows the browser's error page after the retry. */
const refused = new Set<string>();
addEventListener('message', (e) => {
  const d = e.data as { ns?: string; type?: string } | null;
  if (d?.ns !== 'sidegig-frame' || d.type !== 'hello') return;
  for (const [id, f] of frames) {
    if (f.el.contentWindow !== e.source) continue;
    greeted.add(id);
    // A late hello (an app that rewrote its own document): it did load after all.
    if (refused.delete(id)) framesHost.querySelector('.frame-help')?.remove();
  }
});

function frameFor(ctx: Ctx, app: AppEntry): HTMLIFrameElement {
  let f = frames.get(app.id);
  if (!f) {
    // The worker lets sign-in redirects frame only in the sidebar and in tabs whose drawer asked.
    if (ctx.kind === 'drawer') void send({ type: 'drawer-frames' }).catch(() => undefined);
    const el = h('iframe', {
      // The frame helper (content/framefit.ts) only acts in frames with this name.
      name: `sidegig-app-${app.id}`,
      title: app.name,
      allow: 'clipboard-read; clipboard-write; microphone; camera; autoplay; fullscreen; storage-access',
      referrerpolicy: 'strict-origin-when-cross-origin',
    });
    f = { el, lastShown: Date.now(), ready: false };
    frames.set(app.id, f);
    framesHost.append(el);
    // A frame that loads without its helper saying hello (at DOMContentLoaded) is the
    // browser's "refused to connect" page. Usually the site's service worker answered
    // with "don't frame me" before sidegig's header rule could see it (Telegram,
    // Perplexity after you use them in a tab): clear the worker and try once more.
    let retried = false;
    el.addEventListener('load', () => {
      frameReady(app.id);
      // No helper runs on extension stores: such an app can never say hello.
      if (!/^https:/.test(app.url) || isRestricted(app.url)) return;
      setTimeout(() => {
        if (greeted.has(app.id) || frames.get(app.id)?.el !== el) return;
        // Still the error page after the retry: say so (watchFrame) instead of leaving it there.
        if (retried) return void refused.add(app.id);
        retried = true;
        void send({ type: 'clear-sw', url: app.url }).catch(() => undefined).finally(() => (el.src = app.url));
        // Past the helper's 1.5 s repeat hello, for apps that rewrite their document.
      }, 2000);
    });
    // Some apps never finish loading every resource: don't keep the splash up forever.
    setTimeout(() => frameReady(app.id), 12_000);
    // Gmail and X are known to answer from their workers: clear first, then load.
    if (NO_FRAME.has(app.catalogId ?? '')) void send({ type: 'clear-sw', url: app.url }).catch(() => undefined).finally(() => (el.src = app.url));
    else el.src = app.url;
  }
  return f.el;
}

/** If the frame was refused, or never checks in: say what happened and offer the ways out. */
function watchFrame(ctx: Ctx, app: AppEntry, host: HTMLElement) {
  // The card lies over the frame (inside the app bar it was clipped and sat under the frame):
  // one at a time, so drop the one left by the app shown before.
  framesHost.querySelector('.frame-help')?.remove();
  const started = Date.now();
  const check = () => {
    if (!host.isConnected || greeted.has(app.id)) return;
    const no = refused.has(app.id);
    if (!no && Date.now() - started < 12_000) return void setTimeout(check, 500);
    framesHost.querySelector('.frame-help')?.remove();
    const again = () => (greeted.delete(app.id), refused.delete(app.id), frames.get(app.id)?.el.remove(), frames.delete(app.id), void ctx.go('app', { app: app.id }));
    framesHost.append(
      h(
        'div',
        { class: 'frame-help' },
        // Most refusals are a sign-in page that will not show inside another page.
        h('span', {}, no ? `${app.name} didn’t open here. If you’re signed out, sign in to it in a tab, then reload.` : `${app.name} is taking a while.`),
        no ? h('button', { type: 'button', class: 'btn primary', onclick: () => void ext.tabs.create({ url: app.url }) }, 'Open in a tab') : null,
        h('button', { type: 'button', class: 'btn', onclick: again }, 'Reload'),
        h('button', { type: 'button', class: 'btn', onclick: () => void send({ type: 'open-app', appId: app.id, url: app.url, openIn: 'window', side: ctx.settings.rail.side }) }, 'Open in a side window'),
      ),
    );
  };
  setTimeout(check, 500);
}

function reload(app: AppEntry) {
  const f = frames.get(app.id);
  if (!f) return;
  f.ready = false;
  greeted.delete(app.id);
  refused.delete(app.id);
  f.el.src = app.url;
  showSplash(app);
  setTimeout(() => frameReady(app.id), 12_000);
}

setInterval(() => {
  for (const [id, f] of frames) {
    if (!f.el.hidden || alive.has(id) || Date.now() - f.lastShown < SLEEP_MS) continue;
    f.el.remove();
    frames.delete(id);
  }
}, 60_000);

export function showFrames(show: boolean) {
  framesHost.hidden = !show;
}

/** Gmail, Calendar…: switch between the Google accounts signed in to this browser. */
function accountPicker(app: AppEntry): HTMLElement {
  const current = accountIndex(app.url) ?? 0;
  const pick = h('select', { class: 'text-input acct', 'aria-label': 'Google account', hidden: true }) as HTMLSelectElement;
  void (send({ type: 'google-accounts' }) as Promise<{ index: number; email: string }[] | undefined>)
    .then((accounts) => {
      if (!accounts || accounts.length < 2) return;
      pick.replaceChildren(...accounts.map((a) => h('option', { value: String(a.index), selected: a.index === current }, a.email)), h('option', { value: 'add' }, 'Add another account…'));
      pick.hidden = false;
    })
    .catch(() => undefined);
  pick.addEventListener('change', async () => {
    if (pick.value === 'add') {
      pick.value = String(current);
      // The list is kept for a while: ask again next time, so the new account shows up.
      void send({ type: 'google-accounts', fresh: true }).catch(() => undefined);
      return void ext.tabs.create({ url: 'https://accounts.google.com/AddSession' });
    }
    const url = withAccount(app.url, Number(pick.value));
    await updateSettings((s) => {
      const x = s.apps.find((a) => a.id === app.id);
      if (x) x.url = url;
    });
    // The unread card, sign-in codes and summaries follow the account you picked.
    void send({ type: 'refresh-status' }).catch(() => undefined);
    const f = frames.get(app.id);
    if (!f) return;
    // A new account is a new load: clear the site's worker first, as the first load did.
    f.ready = false;
    greeted.delete(app.id);
    refused.delete(app.id);
    framesHost.querySelector('.frame-help')?.remove();
    void send({ type: 'clear-sw', url }).catch(() => undefined).finally(() => (f.el.src = url));
  });
  return pick;
}

/** Returns the app bar and brings the app's frame to the front. */
/** `url`: a page of this app to show (a link rule sent it here). */
export async function appBar(ctx: Ctx, appId?: string, url?: string): Promise<HTMLElement> {
  const apps = ctx.settings.apps;
  const app = apps.find((a) => a.id === appId) ?? apps.find((a) => a.openIn === 'panel') ?? apps[0];
  if (!app) return h('div', { class: 'empty' }, 'No apps yet. Add some in settings.');
  // Only the in-page drawer can't host frame-hostile sites (its top is a web page,
  // so they'd be signed out): those get the docked side window. The sidebar loads them.
  if (NO_FRAME.has(app.catalogId ?? '') && ctx.kind !== 'panel') return sideWindowCard(ctx, app);
  const bar = h('div', { class: 'appbar' });
  // The rail (or the panel's own buttons list) already lists the apps: just name this one.
  bar.append(appFavicon(app, 'fav sm'), h('span', { class: 'app-title' }, app.name));
  if (accountIndex(app.url) !== null) bar.append(accountPicker(app));
  bar.append(
    h('span', { style: { flex: '1' } }),
    iconButton('refresh', 'Reload', () => reload(app)),
    // No phone layout for Gmail: its user agent stays as is (see background/dnr.ts).
    ...(app.url.startsWith('https://mail.google.com/')
      ? []
      : [
          iconButton(
            'phone',
            app.mobile ? 'Use desktop layout' : 'Use mobile layout',
            async () => {
              await updateSettings((s) => {
                const x = s.apps.find((a) => a.id === app.id);
                if (x) x.mobile = !x.mobile;
              });
              // Give the background a moment to swap network rules, then reload.
              setTimeout(() => reload(app), 300);
            },
            app.mobile,
          ),
        ]),
    iconButton('window', 'Open as mini window', () => void send({ type: 'open-app', appId: app.id, url: app.url, openIn: 'window', side: ctx.settings.rail.side })),
    iconButton('external', 'Open in a tab', () => void ext.tabs.create({ url: app.url })),
  );
  if (ctx.kind === 'drawer') {
    // In a page the app can't see your sign-in for most sites; the side panel can.
    bar.insertBefore(
      iconButton('sidebar', 'Open in the browser’s side panel (keeps you signed in)', () => {
        void send({ type: 'open-app', appId: app.id, url: app.url, openIn: 'panel', side: ctx.settings.rail.side });
        ctx.close();
      }),
      bar.querySelector('[aria-label="Open as mini window"]'),
    );
    bar.append(iconButton('close', 'Close (Esc)', () => ctx.close()));
  }
  if (ctx.kind === 'drawer' && needsSignIn(app)) {
    // Browsers keep your sign-ins away from apps embedded in other sites' pages.
    const note = h(
      'div',
      { class: 'signin-note' },
      h('span', {}, `${app.name} needs your sign-in, and browsers don’t share it with apps inside a page. The side panel keeps you signed in.`),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            await updateSettings((s) => {
              const x = s.apps.find((a) => a.id === app.id);
              if (x) x.openIn = 'panel';
            });
            void send({ type: 'open-app', appId: app.id, url: app.url, openIn: 'panel', side: ctx.settings.rail.side });
            ctx.close();
          },
        },
        'Always use the side panel',
      ),
    );
    const wrap = h('div', { class: 'appbar-wrap' }, bar, note);
    attach(ctx, app, url);
    return wrap;
  }
  attach(ctx, app, url);
  if (ctx.kind === 'panel') watchFrame(ctx, app, bar);
  return bar;
}

let lastWindowed = '';

const sameSite = (url: string, appUrl: string) => {
  try {
    const u = new URL(url);
    const host = new URL(appUrl).hostname.replace(/^www\./, '');
    return /^https?:$/.test(u.protocol) && (u.hostname === host || u.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
};


function sideWindowCard(ctx: Ctx, app: AppEntry): HTMLElement {
  const open = () => void send({ type: 'open-app', appId: app.id, url: app.url, openIn: 'window', side: ctx.settings.rail.side });
  // Open it right away the first time you pick it (not on every refresh of this view).
  if (lastWindowed !== app.id) {
    lastWindowed = app.id;
    open();
  }
  for (const f of frames.values()) f.el.hidden = true;
  return h(
    'div',
    { class: 'sidewin' },
    h('div', { class: 'sidewin-icon' }, appFavicon(app, 'fav')),
    h('h2', { class: 'sidewin-title' }, `${app.name} is open beside this window`),
    h('p', { class: 'sidewin-text' }, `${app.name} doesn’t allow itself to run inside another page, so sidegig gives it a slim side window, signed in, right next to your browser. Your browser makes room for it and gets the space back when you close it.`),
    h('button', { class: 'btn primary sidewin-btn', type: 'button', onclick: open }, `Show ${app.name}`),
  );
}

function attach(ctx: Ctx, app: AppEntry, url?: string) {
  alive = new Set(ctx.settings.apps.filter(keepsRunning).map((a) => a.id));
  const el = frameFor(ctx, app);
  if (url && sameSite(url, app.url)) el.src = url;
  for (const [id, f] of frames) {
    const show = id === app.id;
    if (show) f.lastShown = Date.now();
    f.el.hidden = !show;
  }
  showSplash(app);
}

/** Built-in apps you sign in to (all but Translate). Custom sites usually work in a page. */
function needsSignIn(app: AppEntry): boolean {
  const cat = app.catalogId ?? '';
  return !!cat && cat !== 'translate';
}
