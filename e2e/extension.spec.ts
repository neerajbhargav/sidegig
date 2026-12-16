// The built extension (dist/chrome) in a real Chromium, from a fresh profile per test:
// the rail on a web page, the rail-to-drawer channel, drawer embedding, the frame header
// rules and the new tab. A local server stands in for web sites; nothing goes online.
import { test as base, expect, chromium, type BrowserContext, type Frame, type Page, type Worker } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const BUILD = path.resolve(import.meta.dirname, '../dist/chrome');

// /page: a plain page that records every message posted to it.
// /embed: a page that tries to frame the drawer at its plain address.
// /app: refuses to be framed and blocks inline scripts, so a script that runs shows that the headers were removed.
const PAGES: Record<string, { headers?: Record<string, string>; html: (q: URLSearchParams) => string }> = {
  '/page': {
    html: () =>
      `<!doctype html><html lang="en"><title>Local page</title><script>window.__messages = []; addEventListener('message', (e) => __messages.push(e.origin));</script><h1>A local test page</h1><p>${'Some text. '.repeat(80)}</p>`,
  },
  '/embed': {
    html: (q) => `<!doctype html><html lang="en"><title>Embed</title><iframe id="probe" src="chrome-extension://${q.get('id')}/drawer.html#ctx=drawer&view=home"></iframe>`,
  },
  // No doctype: quirks mode, like Hacker News. The viewport width then comes from body, not html.
  '/quirks': {
    html: () => `<html><title>Quirks page</title><div id="bar" style="position:fixed;top:0;left:0;right:0;height:40px;background:#f60">Header</div><p style="margin-top:60px">${'Some text. '.repeat(80)}</p>`,
  },
  '/app': {
    headers: { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; script-src 'none'" },
    html: () => `<!doctype html><html lang="en"><title>app</title><script>document.title = 'script ran';</script><p>app</p>`,
  },
};

type Extension = { id: string; worker: Worker };
const test = base.extend<{ site: string; context: BrowserContext; extension: Extension }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads fixture dependencies from this pattern.
  site: async ({}, use) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const page = PAGES[url.pathname];
      // No icon, quietly: a 404 here would log an error in every test page's console.
      if (url.pathname === '/favicon.ico') return void res.writeHead(204).end();
      if (!page) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...page.headers }).end(page.html(url.searchParams));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    server.close();
  },
  context: async ({ channel }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel,
      headless: true,
      viewport: { width: 1280, height: 720 },
      // The build is loaded over CDP below: branded Chrome ignores --load-extension since 137.
      args: ['--enable-unsafe-extension-debugging'],
      ignoreDefaultArgs: ['--disable-extensions'],
    });
    await use(context);
    await context.close();
  },
  extension: async ({ context }, use) => {
    const browser = context.browser();
    if (!browser) throw new Error('no browser for the persistent context');
    const cdp = await browser.newBrowserCDPSession();
    // Developer mode first: only then does the browser keep the extension's errors (see "no errors" below).
    const setup = await context.newPage();
    await setup.goto('chrome://extensions');
    await setup.evaluate(() => (chrome as unknown as { developerPrivate: { updateProfileConfiguration: (c: object) => Promise<void> } }).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await setup.close();
    const started = context.waitForEvent('serviceworker');
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: BUILD });
    const worker = await started;
    expect(worker.url()).toBe(`chrome-extension://${id}/background.js`);
    // The worker installs its network rules once it has read the settings.
    await expect.poll(() => worker.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length)).toBeGreaterThan(0);
    await use({ id, worker });
  },
});

/** The margin the docked rail (and an open drawer) takes from the page. */
const dockMargin = (page: Page) =>
  page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    return Math.max(Number.parseFloat(s.marginLeft), Number.parseFloat(s.marginRight));
  });

/** The rail's own drawer frame (its address carries the rail's nonce), once loaded. */
async function drawerFrame(page: Page): Promise<Frame> {
  let frame: Frame | undefined;
  await expect.poll(() => (frame = page.frames().find((f) => /^chrome-extension:\/\/[^/]+\/drawer\.html#.*\bn=/.test(f.url())))).toBeTruthy();
  const found = frame as Frame;
  await expect(found.locator('body.ctx-drawer')).toBeAttached();
  return found;
}

/** The rail's box (it lives in a closed shadow root; DevTools can still measure it). */
async function railBox(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  type Node = { nodeId: number; nodeName: string; children?: Node[]; shadowRoots?: Node[] };
  const find = (n: Node): Node | undefined => (n.nodeName === 'SIDEGIG-RAIL' ? n : (n.children ?? []).map(find).find(Boolean));
  const shadow = find(root as Node)?.shadowRoots?.[0];
  expect(shadow).toBeTruthy();
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: (shadow as Node).nodeId, selector: 'nav.rail' });
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
  const [x1, , x2] = model.border;
  return { x1, x2 };
}

/** What chrome://extensions lists under Errors for the build (runtime and manifest). */
async function extensionErrors(context: BrowserContext, id: string): Promise<string[]> {
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  const errors = await page.evaluate(async (id) => {
    type Info = { runtimeErrors?: { message: string }[]; manifestErrors?: { message: string }[] };
    const info = (await (chrome as unknown as { developerPrivate: { getExtensionInfo: (id: string) => Promise<Info> } }).developerPrivate.getExtensionInfo(id)) as Info;
    return [...(info.runtimeErrors ?? []), ...(info.manifestErrors ?? [])].map((e) => e.message);
  }, id);
  await page.close();
  return errors;
}

test('a fresh install, a page and two settings changes leave no errors on the extensions page', async ({ context, extension, site }) => {
  // Nothing sidegig does may log an error either: not in the page it joins, not in its own pages
  // (a daily probe for one browser used to log "net::ERR_FAILED chrome-extension://invalid/").
  const consoleErrors: string[] = [];
  context.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`${new URL(m.page()?.url() ?? 'about:blank').pathname}: ${m.text()}`);
  });
  const page = await context.newPage();
  await page.goto(`${site}/page`);
  await expect(page.locator('sidegig-rail')).toBeAttached();
  for (const own of ['panel.html', 'options.html', 'newtab.html']) {
    const p = await context.newPage();
    await p.goto(`chrome-extension://${extension.id}/${own}`);
    await p.waitForTimeout(1200);
    await p.close();
  }
  // The worker sets up its menus and rules at install, at start and after each save. Overlapping
  // runs used to collide ("Cannot create item with duplicate id ask-selection"): at install about
  // one run in three, so this check was red only some of the time before the fix.
  await extension.worker.evaluate(async () => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings: { rail: { size: string }; savedAt: number } };
    let n = 0;
    const save = () => {
      const next = { ...settings, rail: { ...settings.rail, size: n++ % 2 ? 'compact' : 'comfortable' }, savedAt: Date.now() + 1000 + n };
      return Promise.all([chrome.storage.local.set({ settings: next }), chrome.storage.sync.set({ settings: next })]);
    };
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    // Pairs of saves at a sweep of gaps: at some gap the second set-up run starts inside the first.
    for (const gap of [5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 130, 160]) {
      await save();
      await wait(gap);
      await save();
      await wait(250);
    }
  });
  await page.waitForTimeout(1000);
  // Chrome's own note about its on-device model service, which automation switches off.
  const ours = (list: string[]) => list.filter((m) => !m.includes('Unable to create a text session because the service is not running'));
  expect(ours(await extensionErrors(context, extension.id))).toEqual([]);
  expect(ours(consoleErrors)).toEqual([]);
});

test('on a page with no doctype (quirks mode) the rail and fixed headers still sit at the right edges', async ({ context, extension, site }, info) => {
  expect(extension.id).toBeTruthy();
  const page = await context.newPage();
  await page.goto(`${site}/quirks`);
  expect(await page.evaluate(() => document.compatMode)).toBe('BackCompat');
  await expect(page.locator('sidegig-rail')).toBeAttached();
  await expect.poll(() => dockMargin(page)).toBeGreaterThan(0);
  const margin = await dockMargin(page);
  const vw = await page.evaluate(() => (document.scrollingElement as Element).clientWidth);
  const side = await page.evaluate(() => (document.querySelector('sidegig-rail') as HTMLElement).dataset.side);
  // Fresh-Chrome finding, 2026-10-31: on Hacker News a right-side rail drew 72 px inside the page.
  const { x1, x2 } = await railBox(context, page);
  if (side === 'right') expect(x1).toBeGreaterThanOrEqual(vw - margin - 1);
  else expect(x2).toBeLessThanOrEqual(margin + 1);
  // A full-width fixed header ends where the rail's strip begins, not short of it.
  await expect.poll(() => page.evaluate(() => Math.round((document.getElementById('bar') as HTMLElement).getBoundingClientRect().right))).toBe(side === 'right' ? vw - margin : vw);
  await page.screenshot({ path: info.outputPath('quirks.png') });
});

test('the rail appears on a web page, and the page makes room for it', async ({ context, extension, site }, info) => {
  expect(extension.id).toBeTruthy();
  const page = await context.newPage();
  await page.goto(`${site}/page`);
  await expect(page.locator('sidegig-rail')).toBeAttached();

  // The rail lives in a closed shadow root; DevTools can still measure it.
  const cdp = await context.newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  type Node = { nodeId: number; nodeName: string; children?: Node[]; shadowRoots?: Node[] };
  const find = (n: Node): Node | undefined => (n.nodeName === 'SIDEGIG-RAIL' ? n : (n.children ?? []).map(find).find(Boolean));
  const shadow = find(root as Node)?.shadowRoots?.[0];
  expect(shadow).toBeTruthy();
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: (shadow as Node).nodeId, selector: 'nav.rail' });
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
  const { nodeIds: buttons } = await cdp.send('DOM.querySelectorAll', { nodeId, selector: 'button' });
  const [x1, , x2] = model.border;
  expect(buttons.length).toBeGreaterThan(3);
  expect(model.height).toBeGreaterThan(200);
  // Docked: the page gives up a strip on one edge, and the rail sits inside that strip.
  const margin = await dockMargin(page);
  expect(margin).toBeGreaterThanOrEqual(x2 - x1);
  expect(x2 <= margin + 1 || x1 >= 1280 - margin - 1).toBe(true);
  await page.screenshot({ path: info.outputPath('rail.png') });
});

test('while the browser sidebar shows sidegig, hovering the edge does not bring the page rail back', async ({ context, extension, site }) => {
  const page = await context.newPage();
  await page.goto(`${site}/page`);
  await expect(page.locator('sidegig-rail')).toBeAttached();
  const display = () => page.evaluate(() => (document.querySelector('sidegig-rail') as HTMLElement).style.display);
  // The rail on hover, and the native panel open in this page's window (its heartbeat, as panels.ts writes it).
  await extension.worker.evaluate(async (url) => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings: { rail: { mode: string }; savedAt: number } };
    settings.rail.mode = 'hover';
    settings.savedAt = Date.now() + 1000;
    await chrome.storage.local.set({ settings });
    await chrome.storage.sync.set({ settings });
    const [tab] = await chrome.tabs.query({ url });
    await chrome.storage.local.set({ panelOpen: { [String(tab.windowId)]: { side: 'left', ts: Date.now() } } });
  }, `${site}/page`);
  await expect.poll(display).toBe('none');
  // The hover check runs on animation frames, which a background tab doesn't get (the welcome page opens in front).
  await page.bringToFront();
  const edge = (await page.evaluate(() => (document.querySelector('sidegig-rail') as HTMLElement).dataset.side)) === 'left' ? 1 : 1278;
  const hoverEdge = async () => {
    await page.mouse.move(640, 300);
    await page.mouse.move(edge, 301);
    await page.waitForTimeout(800);
  };
  // Owner, 2026-10-31: "the sidebar repeats on hover again after opening an app on sidebar".
  await hoverEdge();
  expect(await display()).toBe('none');
  // Control: once the panel closes, the same hover brings the rail in.
  await extension.worker.evaluate(() => chrome.storage.local.set({ panelOpen: {} }));
  await hoverEdge();
  const isOpen = () => page.evaluate(() => 'open' in (document.querySelector('sidegig-rail') as HTMLElement).dataset);
  expect(await isOpen()).toBe(true);
  // Leave from the top of the edge, above the rail's own box, never crossing it: it must close
  // (site sweep, 2026-11-12: it stayed open until Escape or a click).
  await page.mouse.move(edge, 5);
  await page.mouse.move(640, 5);
  await page.mouse.move(640, 300);
  await expect.poll(isOpen, { timeout: 3000 }).toBe(false);
});

test('the drawer opens and closes over the private channel; the page sees no messages', async ({ context, extension, site }, info) => {
  const page = await context.newPage();
  await page.goto(`${site}/page`);
  const drawer = await drawerFrame(page); // preloaded on its home view
  const closed = await dockMargin(page);

  // Rail to drawer: the drawer already exists, so the new view travels only over the port.
  await extension.worker.evaluate(
    async ([url, view]) => {
      const [tab] = await chrome.tabs.query({ url });
      await chrome.tabs.sendMessage(tab.id as number, { type: 'open-view', view });
    },
    [`${site}/page`, 'search'],
  );
  await expect(drawer.getByPlaceholder('Search tabs, bookmarks, history, apps')).toBeVisible();
  await expect.poll(() => dockMargin(page)).toBeGreaterThan(closed);
  await page.screenshot({ path: info.outputPath('drawer-search.png') });

  // Drawer to rail: Close asks the rail to close the drawer and give the space back.
  await drawer.getByRole('button', { name: 'Close (Esc)' }).click();
  await expect.poll(() => dockMargin(page)).toBe(closed);

  // Nothing was posted to the page itself.
  expect(await page.evaluate(() => (window as unknown as { __messages: string[] }).__messages)).toEqual([]);
});

test('a web page cannot embed drawer.html', async ({ context, extension, site }) => {
  const page = await context.newPage();
  await page.goto(`${site}/embed?id=${extension.id}`);
  const probe = await (await page.locator('#probe').elementHandle())?.contentFrame();
  // What the frame holds, not the address the browser reports for it (empty since Chrome 157):
  // the browser's "blocked" page, with no extension API in it.
  await expect.poll(() => probe?.evaluate(() => location.href).catch(() => '')).toBe('chrome-error://chromewebdata/');
  expect(await probe?.evaluate(() => typeof (globalThis as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id)).toBe('undefined');
  // The rail's own drawer, at its per-session address, loads on the same page.
  await drawerFrame(page);
});

test('frame header rules match sub-frames only, never a top-level page', async ({ context, extension, site }) => {
  const rules = await extension.worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  const stripping = rules.filter((r) => r.action.responseHeaders?.some((h) => h.operation === 'remove'));
  expect(stripping.length).toBeGreaterThan(0);
  for (const r of stripping) expect(r.condition.resourceTypes).toEqual(['sub_frame']);
  // With default settings no rule matches main_frame at all. (Rule 4, the phone user agent
  // for a docked side window's own tab, is the one exception, and needs a side window.)
  expect(rules.filter((r) => r.condition.resourceTypes?.includes('main_frame' as chrome.declarativeNetRequest.ResourceType))).toEqual([]);

  // Behaviour: a sidegig page frames /app, and the headers are removed, so its script runs...
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extension.id}/newtab.html`);
  const app = `${site}/app`;
  await page.evaluate((src) => {
    const f = document.createElement('iframe');
    f.src = src;
    document.body.append(f);
  }, app);
  await expect.poll(() => page.frames().find((f) => f.url() === app)?.title()).toBe('script ran');
  // ...but the same page opened top-level by the same sidegig page keeps them: the script stays blocked.
  await page.evaluate((src) => {
    location.href = src;
  }, app);
  await page.waitForURL(app);
  await expect(page.locator('p')).toHaveText('app');
  expect(await page.title()).toBe('app');
});

test('an app that will not load in the sidebar says so at once, with a way to open it in a tab', async ({ context, extension }, info) => {
  // A site that refuses the frame (signed out, or its own rules) left the browser's grey error
  // page for 12 s, then "is taking a while". A host that does not resolve stands in for it here.
  await extension.worker.evaluate(async () => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings: { apps: object[]; savedAt: number } };
    settings.apps.push({ id: 'dead', name: 'Dead app', url: 'https://dead.invalid/', openIn: 'panel', mobile: false, badge: false });
    settings.savedAt = Date.now() + 1000;
    await chrome.storage.local.set({ settings });
    await chrome.storage.sync.set({ settings });
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extension.id}/panel.html`);
  await page.evaluate(() => chrome.storage.local.set({ panelRequest: { appId: 'dead', ts: Date.now() } }));
  const help = page.locator('.frame-help');
  await expect(help).toContainText('Dead app didn’t open here', { timeout: 6000 });
  await expect(help.getByRole('button', { name: 'Open in a tab' })).toBeVisible();
  await page.setViewportSize({ width: 420, height: 760 });
  // Really on screen: the card sat inside the scrolling app bar, clipped, under the frame.
  expect(
    await help.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('refused.png') });
  await help.getByRole('button', { name: 'Open in a tab' }).click();
  // The tab's own address (the page in it is the browser's error page for this made-up host).
  await expect.poll(() => extension.worker.evaluate(async () => (await chrome.tabs.query({})).some((t) => (t.url || t.pendingUrl || '').startsWith('https://dead.invalid/')))).toBe(true);
});

test('first run: the welcome page shows a brand icon for every app, never the browser’s blank globe', async ({ context, extension }, info) => {
  // A new profile knows no site icons. At standard screen density small icons are asked for at
  // 16 px, and the blank-globe check compared them with a 64 px globe, so nine grey globes greeted you.
  const page = context.pages().find((p) => p.url().includes('options.html#welcome')) ?? (await context.newPage());
  if (!page.url().includes('#welcome')) await page.goto(`chrome-extension://${extension.id}/options.html#welcome`);
  await page.bringToFront();
  await expect(page.locator('.welcome-app')).toHaveCount(9);
  await expect(page.locator('.welcome-app img')).toHaveCount(0);
  await expect(page.locator('.welcome-preview-apps img')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('welcome.png') });
});

test('My corner: folders by source with pictures, and the connected model sorts them into topics', async ({ context, extension }, info) => {
  // Stand-ins for the saved pages. The YouTube one has a preview picture (og:image), read when it is saved.
  await context.route(/^https:\/\/(x\.com|www\.youtube\.com|www\.instagram\.com|example\.com)\//, (route) =>
    route.fulfill({ contentType: 'text/html', body: route.request().url().includes('youtube') ? '<html><head><meta property="og:image" content="https://i.ytimg.com/vi/fixture/hq.jpg"></head><body></body></html>' : '<html><head><title>Fixture</title></head><body></body></html>' }),
  );
  await context.route('https://i.ytimg.com/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#c9a26b"/></svg>' }));
  // A stand-in for the model provider: one model, and an answer that groups the three saves.
  await context.route('https://api.openai.com/**', (route) => {
    if (route.request().url().endsWith('/v1/models')) return route.fulfill({ json: { data: [{ id: 'gpt-fixture' }] } });
    const say = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    return route.fulfill({ contentType: 'text/event-stream', body: `${say('{"1": "Cooking", "2": "Space", ')}${say('"3": "Space"}')}data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n` });
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extension.id}/newtab.html`);
  await page.evaluate(async () => {
    await chrome.storage.local.set({ ntChoiceMade: true, aiKeys: { openai: 'fixture-key' } });
    // Saved the way the right-click menu and the paste box save.
    for (const [url, title] of [['https://x.com/NASA/status/1', 'Artemis rollout photos'], ['https://www.youtube.com/watch?v=1', 'How rockets land'], ['https://www.instagram.com/p/abc/', 'Sourdough in a dutch oven']]) {
      await chrome.runtime.sendMessage({ type: 'save-link', url, title });
      // One save at a time, as a person saves: wait until it is stored.
      for (let i = 0; i < 50 && !(((await chrome.storage.local.get('edSaved')).edSaved ?? []) as { url: string }[]).some((x: { url: string }) => x.url === url); i++) await new Promise((done) => setTimeout(done, 50));
    }
  });
  // The picture follows the save: wait until the YouTube save has it.
  await expect.poll(() => page.evaluate(async () => (((await chrome.storage.local.get('edSaved')).edSaved ?? []) as { url: string; image?: string }[]).find((x) => x.url.includes('youtube'))?.image), { timeout: 15_000 }).toBe('https://i.ytimg.com/vi/fixture/hq.jpg');
  await page.reload();
  await page.getByRole('tab', { name: 'My corner' }).click();
  const corner = page.locator('.corner');
  await expect(corner.locator('.corner-card')).toHaveCount(3);
  await expect(corner.locator('.corner-folder-name')).toHaveText(['Instagram', 'YouTube', 'X']);
  await expect(corner.locator('.corner-pills .chip[aria-pressed="true"]')).toHaveText('All3');
  // Only the save with a picture shows one, and it loads.
  await expect(corner.locator('.corner-card.has-pic')).toHaveCount(1);
  await expect.poll(() => corner.locator('.corner-card.has-pic .corner-pic').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  // A folder opens to its saves; All shows everything again.
  await corner.locator('.corner-folder').filter({ hasText: 'YouTube' }).click();
  await expect(corner.locator('.corner-card')).toHaveCount(1);
  await expect(corner.locator('.corner-title')).toHaveText('YouTube 1 save');
  await corner.locator('.corner-pills .chip').first().click();
  await expect(corner.locator('.corner-card')).toHaveCount(3);
  // The list view shows the same saves, one per row.
  await corner.getByRole('button', { name: 'List', exact: true }).click();
  await expect(corner.locator('.corner-row')).toHaveCount(3);
  await corner.getByRole('button', { name: 'Grid', exact: true }).click();
  await corner.getByRole('button', { name: 'Sort with your model' }).click();
  await expect(corner.locator('.corner-folder-name')).toHaveText(['Space', 'Cooking']);
  await expect(corner.getByRole('status')).toHaveText('Sorted 3 saves.');
  // The switch highlights the tab that is open (it was sized for two tabs).
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => { const seg = document.querySelector('.nt-pages') as HTMLElement; const tab = seg.querySelector('[aria-selected="true"]') as HTMLElement; const pill = getComputedStyle(seg, '::before'); const left = seg.getBoundingClientRect().left + Number.parseFloat(pill.left) + new DOMMatrix(pill.transform).m41; const t = tab.getBoundingClientRect(); return { off: Math.abs(left + Number.parseFloat(pill.width) / 2 - (t.left + t.width / 2)) < 2, tab: tab.textContent }; })).toEqual({ off: true, tab: 'My corner' });
  await page.screenshot({ path: info.outputPath('corner.png') });
  // Paste a link: it joins the list, unsorted.
  await corner.getByLabel('Link to save').fill('https://example.com/article');
  await corner.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(corner.locator('.corner-card')).toHaveCount(4);
});

test('My corner: Import from X reads the bookmarks page as it scrolls, once per post', async ({ context, extension }) => {
  // A stand-in for x.com/i/bookmarks with X's markup: two posts at first, a third appears on scroll.
  // The first post has a photo, which becomes its picture in My corner.
  const post = (user: string, id: number, text: string) => `<article data-testid="tweet"><div data-testid="User-Name">${user} Name</div><a href="/${user}/status/${id}"><time>Nov 3</time></a><div data-testid="tweetText">${text}</div>${id === 1 ? '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/fixture.jpg"></div>' : ''}<a href="/${user}/status/${id}/analytics">views</a></article>`;
  await context.route('https://pbs.twimg.com/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#8d9a84"/></svg>' }));
  await context.route('https://x.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Bookmarks / X</title><body style="height:6000px">${post('nasa', 1, 'Artemis rollout')}${post('mdn', 2, 'CSS anchor positioning')}<script>addEventListener('scroll', () => { if (!document.getElementById('late')) document.body.insertAdjacentHTML('beforeend', '<div id="late">${post('late', 3, 'Loaded on scroll')}</div>'); }, { once: true });</script>`,
    }),
  );
  // The import uses a bookmarks tab that is already open (the stand-in cannot reach a tab the extension opens).
  const x = await context.newPage();
  await x.goto('https://x.com/i/bookmarks');
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extension.id}/newtab.html`);
  await page.evaluate(() => chrome.storage.local.set({ ntChoiceMade: true }));
  await page.reload();
  await page.getByRole('tab', { name: 'My corner' }).click();
  const corner = page.locator('.corner');
  await corner.getByRole('button', { name: 'Import from X' }).click();
  await expect(corner.getByRole('status')).toHaveText('Read 3 bookmarks from X: 3 new.', { timeout: 30_000 });
  await expect(corner.locator('.corner-card')).toHaveCount(3);
  await expect(corner.locator('.corner-folder-name')).toHaveText(['X']);
  await expect(corner.locator('.corner-hit').first()).toHaveAttribute('href', /^https:\/\/x\.com\/(nasa|mdn|late)\/status\/\d$/);
  await expect(corner.locator('.corner-card.has-pic .corner-pic')).toHaveAttribute('src', 'https://pbs.twimg.com/media/fixture.jpg');
  // Again: nothing is saved twice.
  await corner.getByRole('button', { name: 'Import from X' }).click();
  await expect(corner.getByRole('status')).toHaveText('Read 3 bookmarks from X: 0 new.', { timeout: 30_000 });
  await expect(corner.locator('.corner-card')).toHaveCount(3);
});

test('a prompt typed by Ask and not sent is gone when the AI app opens again; your own draft stays', async ({ context, extension }) => {
  // A stand-in for claude.ai that keeps an unsent draft, as Claude, ChatGPT and Gemini do:
  // the owner saw every later open of the app come up with sidegig's old prompt in it.
  await context.route('https://claude.ai/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Claude</title><textarea id="c"></textarea><button aria-label="Send message">Send</button><script>
        const c = document.getElementById('c');
        c.addEventListener('input', () => localStorage.setItem('draft', c.value));
        setTimeout(() => { c.value = localStorage.getItem('draft') || ''; }, 300);
      </script>`,
    }),
  );
  const prompt = 'Summarize this page and point out anything I should pay attention to.\n\nTitle: New Tab\nURL: chrome://newtab/';
  // Every Ask path (rail, panel, menu, shortcut, new tab, edition) hands over through aiPending.
  await extension.worker.evaluate((text) => chrome.storage.local.set({ aiPending: { id: 'p_1', appId: 'claude', host: 'claude.ai', text, autoSend: false, created: Date.now() } }), prompt);
  const page = await context.newPage();
  await page.goto('https://claude.ai/new');
  const composer = page.locator('#c');
  await expect(composer).toHaveValue(prompt);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('draft'))).toBe(prompt);
  // A plain open: no Ask.
  await page.goto('https://claude.ai/new');
  await page.waitForTimeout(2500);
  await expect(composer).toHaveValue('');
  // Text you typed yourself is yours: it stays.
  await composer.fill('my own words');
  await composer.dispatchEvent('input');
  await page.goto('https://claude.ai/new');
  await page.waitForTimeout(2500);
  await expect(composer).toHaveValue('my own words');
});

test('the new tab fits 1280x720 without scrolling or clipping, calm or full', async ({ context, extension }, info) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extension.id}/newtab.html`);
  const measure = async () => {
    await expect(page.locator('.nt-grid .gw').first()).toBeVisible();
    return page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const grid = document.querySelector<HTMLElement>('.nt-grid');
      return {
        width: innerWidth,
        height: innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        flow: grid?.dataset.flow,
        widgets: [...document.querySelectorAll<HTMLElement>('.nt-grid .gw')].map((w) => {
          const card = w.querySelector<HTMLElement>('.nt-card');
          return { id: w.dataset.w, hidden: w.hidden, bottom: w.getBoundingClientRect().bottom, clips: !!card && card.scrollHeight > card.clientHeight + 3 };
        }),
      };
    });
  };
  const fits = (r: Awaited<ReturnType<typeof measure>>) => {
    expect([r.width, r.height]).toEqual([1280, 720]);
    expect(r.flow).toBe('false'); // the one-screen grid, not the scrolling fallback
    expect(r.scrollWidth).toBeLessThanOrEqual(r.width);
    expect(r.scrollHeight).toBeLessThanOrEqual(r.height);
    for (const w of r.widgets) expect(w, `widget ${w.id}`).toMatchObject({ hidden: false, clips: false });
    for (const w of r.widgets) expect(w.bottom, `widget ${w.id}`).toBeLessThanOrEqual(r.height);
  };
  // A new install: the calm first run.
  const calm = await measure();
  fits(calm);
  expect(calm.widgets.map((w) => w.id).sort()).toEqual(['bookmarks', 'clock', 'search']);
  await page.screenshot({ path: info.outputPath('newtab-1280x720-calm.png') });
  // Settings saved before v12 keep the old desk, and it still fits.
  await page.evaluate(async () => {
    await chrome.storage.local.set({ settings: { version: 11 } });
    await chrome.storage.sync.set({ settings: { version: 11 } });
  });
  await page.reload();
  const full = await measure();
  fits(full);
  expect(full.widgets.length).toBeGreaterThanOrEqual(6);
  await page.screenshot({ path: info.outputPath('newtab-1280x720.png') });
});
