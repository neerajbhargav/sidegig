// Aside answers no probe, so its own new tab is the one sign it is Aside: when a
// finished new tab holds someone else's page in a Chromium with no vendor brand,
// sidegig remembers it is in Aside (so Ask offers Aside's assistant and chats again).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const data: Record<string, unknown> = {};
const area = {
  get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
  set: async (v: object) => void Object.assign(data, structuredClone(v)),
};
let onUpdated: ((id: number, change: { status?: string }, tab: { url?: string }) => Promise<void>) | undefined;
const updates: string[] = [];
(globalThis as any).chrome = {
  storage: { local: area, sync: area },
  runtime: { getURL: (p: string) => `chrome-extension://fixture/${p}`, getContexts: async () => [] },
  tabs: { onUpdated: { addListener: (cb: typeof onUpdated) => void (onUpdated = cb) }, update: async (_id: number, u: { url: string }) => void updates.push(u.url) },
};
Object.defineProperty(globalThis.navigator, 'userAgentData', { value: { brands: [{ brand: 'Not A(Brand' }, { brand: 'Chromium' }] } });

test('a new tab that holds another page in an unbranded Chromium marks the browser as Aside, before desk.html loads', async () => {
  const { deskOnNewTabs } = await import('../src/background/desk.ts');
  deskOnNewTabs();
  assert.ok(onUpdated, 'listens in an unbranded Chromium');
  await onUpdated(1, { status: 'complete' }, { url: 'chrome://newtab/' });
  assert.deepEqual(updates, ['chrome-extension://fixture/desk.html']);
  assert.equal((data.browserAi as { aside?: boolean } | undefined)?.aside, true);
});
