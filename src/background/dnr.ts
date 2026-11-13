// Network rules that let sites load inside sidegig's own panel.
//
// Most sites refuse to be framed (X-Frame-Options / CSP frame-ancestors). We
// remove those two headers ONLY for frames that load inside sidegig's panel,
// never for normal browsing:
//   - session rules scoped to tabId -1 (requests that don't belong to a tab:
//     the browser's side panel / sidebar), and
//   - either initiated by sidegig itself, or going to one of the user's app hosts
//     (or a sign-in host they redirect through).
// "drawer" apps (inside a page) additionally get a rule limited to frames that
// sidegig's own pages initiate.
import type { AppEntry } from '../shared/types.ts';
import { ext } from '../shared/api.ts';

type Rule = chrome.declarativeNetRequest.Rule;

export const AUTH_HOSTS = [
  'accounts.google.com',
  'ogs.google.com',
  'accounts.x.ai',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'auth.openai.com',
  'github.com',
];

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

const stripFrameHeaders: chrome.declarativeNetRequest.RuleAction = {
  type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
  responseHeaders: [
    { header: 'x-frame-options', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation },
    { header: 'content-security-policy', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation },
    { header: 'content-security-policy-report-only', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation },
  ],
  // Some servers refuse requests that announce themselves as frames; present
  // the panel's page load like a normal document load instead.
  requestHeaders: [
    { header: 'sec-fetch-dest', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: 'document' },
    { header: 'sec-fetch-site', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: 'same-origin' },
  ],
};

/**
 * `drawerTabs`: tabs whose in-page drawer shows an app. Navigations inside app
 * frames (rule 2) are only changed there and in the browser sidebar, which has
 * no tab (-1); an app host framing another app host in a normal page gets nothing.
 */
export function buildRules(apps: AppEntry[], extensionHosts: string[], sideTabs: number[] = [], drawerTabs: number[] = []): Rule[] {
  const rules: Rule[] = [];
  let id = 1;
  const appHosts = [...new Set(apps.map((a) => hostOf(a.url)).filter(Boolean))];
  const sub = ['sub_frame' as chrome.declarativeNetRequest.ResourceType];
  const trusted = [...new Set([...appHosts, ...AUTH_HOSTS])];

  // 1. Frames sidegig's own pages open (the sidebar panel, the in-page panel).
  rules.push({ id: id++, priority: 1, action: stripFrameHeaders, condition: { resourceTypes: sub, initiatorDomains: extensionHosts } });
  // 2. Navigations inside those frames: sign-in redirects and in-app links, started by
  //    the app (or its sign-in page) itself. A third-party site embedding these apps
  //    doesn't match, because it isn't one of the initiators.
  if (appHosts.length) {
    rules.push({
      id: id++,
      priority: 1,
      action: stripFrameHeaders,
      condition: { resourceTypes: sub, requestDomains: trusted, initiatorDomains: [...extensionHosts, ...trusted], tabIds: [-1, ...drawerTabs] },
    });
  }
  // 3. Mobile layout: ask for the phone version, only for frames sidegig shows.
  //    Never for Gmail: a changed user agent makes Google ask you to sign in again.
  const mobileHosts = apps.filter((a) => a.mobile).map((a) => hostOf(a.url)).filter((h) => h && h !== 'mail.google.com');
  if (mobileHosts.length) {
    rules.push({
      id: id++,
      priority: 2,
      action: {
        type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
        requestHeaders: [
          { header: 'user-agent', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: MOBILE_UA },
          { header: 'sec-ch-ua-mobile', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: '?1' },
          // Skip cached desktop copies so the switch takes effect immediately.
          { header: 'if-none-match', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation },
        ],
      },
      condition: { resourceTypes: sub, requestDomains: mobileHosts, initiatorDomains: [...extensionHosts, ...trusted] },
    });
    // 4. sidegig's docked side windows (Gmail, X): the whole window is narrow, so the phone layout fits it.
    if (sideTabs.length) {
      rules.push({
        id: id++,
        priority: 2,
        action: rules[rules.length - 1].action,
        condition: { resourceTypes: ['main_frame' as chrome.declarativeNetRequest.ResourceType, 'sub_frame' as chrome.declarativeNetRequest.ResourceType], tabIds: sideTabs, requestDomains: mobileHosts },
      });
    }
  }
  return rules;
}

/**
 * The Art Institute of Chicago serves its public-domain pictures (the Monuments wallpapers) only
 * to apps that name themselves with this header, as its API terms ask. Only sidegig's own pages'
 * requests to that one host carry it. A fixed id above the frame rules.
 */
export function museumRule(extensionHosts: string[]): Rule {
  return {
    id: 1000,
    priority: 1,
    action: { type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType, requestHeaders: [{ header: 'AIC-User-Agent', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: 'sidegig (https://github.com/neerajbhargav/sidegig)' }] },
    condition: { resourceTypes: ['image', 'xmlhttprequest'] as chrome.declarativeNetRequest.ResourceType[], requestDomains: ['www.artic.edu'], initiatorDomains: extensionHosts },
  };
}

let lastApps: AppEntry[] = [];
let sideTabs: number[] = [];
let drawerTabs: number[] = [];
/** A docked side window's tab (or none): its pages get the phone layout. */
export async function setSideTabs(ids: number[]): Promise<void> {
  sideTabs = [...new Set(ids)];
  await applyRules(lastApps);
}
export async function setDrawerTabs(ids: number[]): Promise<void> {
  drawerTabs = [...new Set(ids)];
  await applyRules(lastApps);
}

export async function applyRules(apps: AppEntry[]): Promise<void> {
  lastApps = apps;
  const dnr = (ext as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  // The extension's own host, and the drawer's per-session random host (use_dynamic_url):
  // frames the in-page drawer opens are started from the second one.
  const hosts = [...new Set(['/', 'drawer.html'].map((p) => new URL(ext.runtime.getURL(p)).hostname))];
  const existing = await dnr.getSessionRules();
  await dnr.updateSessionRules({
    removeRuleIds: existing.map((r: Rule) => r.id),
    addRules: [...buildRules(apps, hosts, sideTabs, drawerTabs), museumRule(hosts)],
  });
}
