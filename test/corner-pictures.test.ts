// My corner's pictures (plan 2026-11-14, phase 3): the og:image read when saving,
// the post media read on an X import, and nothing but https ever shown.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let local: Record<string, unknown> = {};
const listeners = new Set<(...args: any[]) => void>();
let pages: Record<string, { html: string; type?: string }> = {};
const fetched: { url: string; credentials?: string }[] = [];
(globalThis as any).chrome = {
  runtime: { id: 'fixture', getURL: (p: string) => `chrome-extension://fixture/${p}` },
  storage: {
    local: {
      get: async (key: string | string[]) => Object.fromEntries((Array.isArray(key) ? key : [key]).map((k) => [k, structuredClone(local[k])])),
      set: async (values: Record<string, unknown>) => { Object.assign(local, structuredClone(values)); },
    },
    onChanged: { addListener: (fn: (...args: any[]) => void) => listeners.add(fn), removeListener: (fn: (...args: any[]) => void) => listeners.delete(fn) },
  },
  scripting: { executeScript: async () => { throw new Error('no tab'); } },
};
(globalThis as any).fetch = async (url: string, init: RequestInit = {}) => {
  fetched.push({ url, credentials: init.credentials });
  const page = pages[url];
  if (!page) return new Response('not found', { status: 404 });
  return new Response(page.html, { headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } });
};

const { ogImage, safeImage, splitPost, xSave } = await import('../src/shared/corner.ts');
const { saveLink, saveMany } = await import('../src/background/edition.ts');

beforeEach(() => { local = {}; pages = {}; fetched.length = 0; });

test('og:image: any attribute order and quoting, relative to the page, https only, secure_url first', () => {
  const base = 'https://example.com/post/1';
  assert.equal(ogImage('<meta property="og:image" content="https://cdn.example.com/a.jpg">', base), 'https://cdn.example.com/a.jpg');
  assert.equal(ogImage("<meta content='/img/b.png' property='og:image'/>", base), 'https://example.com/img/b.png');
  assert.equal(ogImage('<meta property=og:image content=https://cdn.example.com/c.jpg>', base), 'https://cdn.example.com/c.jpg');
  assert.equal(ogImage('<meta property="og:image" content="https://a.example/x.jpg?w=1&amp;h=2"><meta property="og:image:secure_url" content="https://a.example/secure.jpg">', base), 'https://a.example/secure.jpg');
  // Plain http cannot show on an extension page: the twitter card picture is used instead.
  assert.equal(ogImage('<meta property="og:image" content="http://a.example/x.jpg"><meta name="twitter:image" content="https://a.example/t.jpg">', base), 'https://a.example/t.jpg');
  assert.equal(ogImage('<meta property="og:image" content="https://a.example/x.jpg?w=1&amp;h=2">', base), 'https://a.example/x.jpg?w=1&h=2');
  assert.equal(ogImage('<meta property="og:title" content="No picture"><title>x</title>', base), '');
  assert.equal(ogImage('<meta property="og:image" content="javascript:alert(1)">', base), '');
});

test('a picture address is https or nothing', () => {
  assert.equal(safeImage('data:image/png;base64,AAAA'), '');
  assert.equal(safeImage('javascript:alert(1)'), '');
  assert.equal(safeImage('http://a.example/x.jpg'), '');
  assert.equal(safeImage('//cdn.example.com/x.jpg', 'https://example.com/'), 'https://cdn.example.com/x.jpg');
  assert.equal(safeImage('not a url'), '');
});

test('a saved X post reads as its author and its words; other saves keep their title', () => {
  assert.deepEqual(splitPost('https://x.com/ana/status/1', 'Studio Ana: Folders that look like folders.'), { by: 'Studio Ana', text: 'Folders that look like folders.' });
  assert.deepEqual(splitPost('https://x.com/ana/status/1', 'Post by @ana'), { by: '', text: 'Post by @ana' });
  assert.deepEqual(splitPost('https://example.com/a', 'Design: a primer'), { by: '', text: 'Design: a primer' });
});

test('an X import keeps the post picture when it is https', () => {
  assert.equal(xSave({ href: '/ana/status/1', name: 'Ana', text: 'Hi', image: 'https://pbs.twimg.com/media/a.jpg' })?.image, 'https://pbs.twimg.com/media/a.jpg');
  assert.equal(xSave({ href: '/ana/status/1', name: 'Ana', text: 'Hi', image: 'data:image/gif;base64,R0lG' })?.image, undefined);
  assert.equal(xSave({ href: '/ana/status/1', name: 'Ana', text: 'Hi' })?.image, undefined);
});

test('saving a link stores it at once, then its og:image, read once without cookies', async () => {
  pages['https://example.com/article'] = { html: '<html><head><meta property="og:image" content="/cover.jpg"></head><body>…</body></html>' };
  await saveLink('https://example.com/article', 'An article');
  const saved = local.edSaved as { url: string; image?: string }[];
  assert.equal(saved.length, 1);
  assert.equal(saved[0].image, 'https://example.com/cover.jpg');
  assert.deepEqual(fetched, [{ url: 'https://example.com/article', credentials: 'omit' }]);
  // Saving it again changes nothing and fetches nothing.
  await saveLink('https://example.com/article', 'An article');
  assert.equal(fetched.length, 1);
  // A page with no picture, or one that is not HTML, saves without one.
  pages['https://example.com/file.pdf'] = { html: '%PDF', type: 'application/pdf' };
  await saveLink('https://example.com/file.pdf', 'A file');
  assert.equal((local.edSaved as { image?: string }[])[0].image, undefined);
});

test('an import adds pictures, and fills them in for posts saved before pictures were kept', async () => {
  local.edSaved = [{ id: 'url:https://x.com/a/status/1', kind: 'read', source: 'x.com', title: 'A: old', url: 'https://x.com/a/status/1', by: 'x.com', topic: '', savedAt: 1 }];
  const added = await saveMany([
    { url: 'https://x.com/a/status/1', title: 'A: old', image: 'https://pbs.twimg.com/media/1.jpg' },
    { url: 'https://x.com/b/status/2', title: 'B: new', image: 'https://pbs.twimg.com/media/2.jpg' },
    { url: 'https://x.com/c/status/3', title: 'C: text only' },
  ]);
  assert.equal(added, 2);
  const byUrl = Object.fromEntries((local.edSaved as { url: string; image?: string }[]).map((x) => [x.url, x.image]));
  assert.deepEqual(byUrl, { 'https://x.com/a/status/1': 'https://pbs.twimg.com/media/1.jpg', 'https://x.com/b/status/2': 'https://pbs.twimg.com/media/2.jpg', 'https://x.com/c/status/3': undefined });
});
