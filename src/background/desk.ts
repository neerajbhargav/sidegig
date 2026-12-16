// Some browsers show their own new tab whatever the override list says. Aside does,
// and it also sends any extension's newtab.html back to its own page (and it doesn't
// say it is Aside: its only brand is "Chromium"). So in a Chromium with no vendor brand,
// when your sidegig new tab is on and a finished new tab holds someone else's page, it
// opens the same page as desk.html (a copy the build makes). Never in Chrome, Edge, Brave
// or Opera: there a new tab that isn't sidegig's is one you chose (another extension).
// That same moment is how sidegig knows it is in Aside, which answers no probe: it
// remembers it (browserAi), so Ask offers Aside's own assistant and your Aside chats.
import { ext } from '../shared/api.ts';
import { loadSettings, setLocal } from '../shared/storage.ts';

/** A Chromium with no vendor of its own: brands are only "Chromium" and the "Not A Brand" filler. */
export const unbranded = (brands: string[]) => brands.includes('Chromium') && brands.every((b) => b === 'Chromium' || /not.*brand/i.test(b));

/** A finished new tab that isn't sidegig's, while sidegig's new tab is on. */
export const takesNewTab = (url: string | undefined, newtabOn: boolean, oursInTab: number) => url === 'chrome://newtab/' && newtabOn && oursInTab === 0;

export function deskOnNewTabs() {
  const getContexts = (ext.runtime as { getContexts?: typeof chrome.runtime.getContexts }).getContexts;
  const brands = ((navigator as { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? []).map((b) => b.brand);
  if (!getContexts || !unbranded(brands)) return;
  ext.tabs.onUpdated.addListener(async (tabId, change, tab) => {
    if (change.status !== 'complete' || tab.url !== 'chrome://newtab/') return;
    const ours = await getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType], tabIds: [tabId] }).catch(() => null);
    if (!ours || !takesNewTab(tab.url, (await loadSettings()).newtab.enabled, ours.length)) return;
    await setLocal('browserAi', { aside: true, at: Date.now() });
    void ext.tabs.update(tabId, { url: ext.runtime.getURL('desk.html') }).catch(() => undefined);
  });
}
