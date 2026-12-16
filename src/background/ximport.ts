// Import your X bookmarks into My corner. X has no free API for bookmarks, so this
// reads your own bookmarks page in your signed-in browser, the way you would: it
// opens the page, scrolls it and takes each post's link, author and text. No X
// API, no password, nothing sent anywhere. X can change its page; then the reader
// finds nothing and says so.
import { ext } from '../shared/api.ts';
import { xSave, type XPost } from '../shared/corner.ts';
import { saveMany } from './edition.ts';

// X now forwards this address to /i/history, whose first tab is Bookmarks (seen 2026-11-14).
const BOOKMARKS = 'https://x.com/i/bookmarks';
export const isBookmarks = (url = '') => /^https:\/\/x\.com\/i\/(bookmarks|history)\/?([?#]|$)/.test(url);
// ponytail: stops at 800 posts or 90 s; run it again for more (saves are de-duplicated).
const MAX_POSTS = 800;

/** Runs inside the X page: scroll to the end, collecting each post once. Self-contained. */
async function readPosts(max: number): Promise<{ posts: XPost[]; signedOut: boolean }> {
  const seen = new Map<string, XPost>();
  const take = () => {
    for (const post of document.querySelectorAll('article[data-testid="tweet"]')) {
      const link = post.querySelector<HTMLAnchorElement>('a[href*="/status/"] time')?.closest('a') ?? post.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
      const href = link?.getAttribute('href') ?? '';
      if (!href || seen.has(href)) continue;
      // The first photo, or a video's poster, as the save's picture.
      const image = post.querySelector<HTMLImageElement>('[data-testid="tweetPhoto"] img')?.src ?? post.querySelector<HTMLVideoElement>('video[poster]')?.poster ?? '';
      seen.set(href, { href, name: (post.querySelector('[data-testid="User-Name"]') as HTMLElement | null)?.innerText ?? '', text: (post.querySelector('[data-testid="tweetText"]') as HTMLElement | null)?.innerText ?? '', image });
    }
  };
  const started = Date.now();
  let idle = 0;
  while (seen.size < max && idle < 6 && Date.now() - started < 90_000) {
    const before = seen.size;
    take();
    window.scrollBy(0, window.innerHeight * 2);
    await new Promise((done) => setTimeout(done, 700));
    take();
    idle = seen.size === before ? idle + 1 : 0;
  }
  return { posts: [...seen.values()].slice(0, max), signedOut: /\/(login|i\/flow)/.test(location.pathname) };
}

const loaded = (tabId: number) =>
  new Promise<void>((done) => {
    const check = (id: number, change: { status?: string }) => {
      if (id !== tabId || change.status !== 'complete') return;
      ext.tabs.onUpdated.removeListener(check);
      done();
    };
    ext.tabs.onUpdated.addListener(check);
    setTimeout(done, 20_000);
  });

export async function importX(): Promise<{ ok: boolean; added: number; found: number; message?: string }> {
  // In front: a hidden tab does not draw, and X only loads posts that are drawn.
  // Your bookmarks tab if one is open (it stays open afterwards); a new one otherwise.
  const open = (await ext.tabs.query({ url: 'https://x.com/i/*' })).find((t) => isBookmarks(t.url));
  const tab = open ?? (await ext.tabs.create({ url: BOOKMARKS, active: true }));
  if (tab.id === undefined) return { ok: false, added: 0, found: 0, message: 'Could not open X.' };
  if (open) {
    await ext.tabs.update(tab.id, { active: true });
    if (open.windowId !== undefined) await ext.windows.update(open.windowId, { focused: true }).catch(() => undefined);
  } else await loaded(tab.id);
  try {
    const [run] = await ext.scripting.executeScript({ target: { tabId: tab.id }, func: readPosts, args: [MAX_POSTS] });
    const { posts, signedOut } = run.result as Awaited<ReturnType<typeof readPosts>>;
    // A reused tab can have moved on (to Likes, say): only the bookmarks list is imported.
    if (!isBookmarks((await ext.tabs.get(tab.id)).url)) return { ok: false, added: 0, found: 0, message: signedOut ? 'Sign in to X in this browser, then import again.' : 'X did not show your bookmarks. Open them on X, then import again.' };
    if (signedOut) return { ok: false, added: 0, found: 0, message: 'Sign in to X in this browser, then import again.' };
    const saves = posts.map(xSave).filter((s) => s !== null);
    if (!saves.length) return { ok: false, added: 0, found: 0, message: 'No bookmarks found on the X page. If you have some, X may have changed its page.' };
    const added = await saveMany(saves);
    if (!open) void ext.tabs.remove(tab.id).catch(() => undefined);
    return { ok: true, added, found: saves.length };
  } catch (e) {
    return { ok: false, added: 0, found: 0, message: `Could not read the X page: ${(e as Error).message}` };
  }
}
