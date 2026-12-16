import type { AppEntry, Settings } from './types.ts';
import { CATALOG, DEFAULT_PINNED, catalogById, PHONE_FIT } from './catalog.ts';
import { DEFAULT_SPACE } from './theme.ts';

export const SETTINGS_VERSION = 12;

export function appFromCatalog(id: string): AppEntry {
  const c = catalogById(id);
  if (!c) throw new Error(`Unknown catalog app: ${id}`);
  return { id: c.id, name: c.name, url: c.url, openIn: 'panel', mobile: PHONE_FIT.has(c.id), badge: c.badge !== 'none', catalogId: c.id };
}

/** Messengers keep running while hidden so their messages and badges stay current. */
export const keepsRunning = (a: Pick<AppEntry, 'keepAlive' | 'catalogId'>): boolean => a.keepAlive ?? catalogById(a.catalogId ?? '')?.category === 'Messaging';

type Widgets = Settings['newtab']['widgets'];
/**
 * A new tab starts calm: the clock, one search box and your bookmarks. Every
 * other widget is off and one click away in Customize. For you keeps its page
 * beside the desk (the top bar is the owner's call).
 */
export const CALM_WIDGETS: Widgets = { greeting: false, brief: false, weather: false, calendar: false, pomodoro: false, notes: false, bookmarks: true, reading: false, tabs: false, calculator: false, feed: true };
/** The first run before settings v12. Settings saved before then keep any of these they did not store (see migrate). */
export const LEGACY_NEWTAB = {
  clock: true,
  todo: true,
  aiTab: true,
  widgets: { greeting: true, brief: false, weather: true, calendar: true, pomodoro: true, notes: true, bookmarks: true, reading: false, tabs: false, calculator: false, feed: true } satisfies Widgets,
};

export function defaultSettings(): Settings {
  return {
    version: SETTINGS_VERSION,
    rail: {
      mode: 'docked',
      side: 'left',
      hotZone: 6,
      delay: 120,
      size: 'comfortable',
      excluded: [],
      floatOn: [],
      hideInFullscreen: true,
    },
    drawer: { width: 400, apps: {} },
    theme: {
      mode: 'page',
      base: '#808080',
      accent: '',
      contrast: 50,
      radius: 10,
      scale: 100,
      icons: 'original',
      customCss: '',
      space: { ...DEFAULT_SPACE, colors: [...DEFAULT_SPACE.colors] },
    },
    apps: DEFAULT_PINNED.filter((id) => CATALOG.some((c) => c.id === id)).map(appFromCatalog),
    stacks: { spaces: [], activeSpace: '' },
    ai: {
      instructions: '',
      defaultApp: 'claude',
      selectionTemplate: '{text}\n\nSource: {title}\n{url}',
      pageTemplate: 'Summarize this page and point out anything I should pay attention to.\n\nTitle: {title}\nURL: {url}\n\n{text}',
      autoSend: false,
      maxChars: 12000,
    },
    status: { github: false, vercel: false, gmail: false, intervalMin: 5 },
    rules: [],
    sleep: { enabled: false, afterMin: 60 },
    newtab: {
      enabled: true,
      look: 'space',
      calmImages: true,
      clock: true,
      aiTab: true,
      clockStyle: 'digital',
      zone2: '',
      name: '',
      title: '',
      tag: '',
      message: '',
      engine: 'default',
      accent: '',
      background: { kind: 'none', ref: '', treatment: 'photo', inks: 'theme', dim: 0, blur: 0, rotate: 'tab' },
      collections: [],
      custom: { bg: '#f1ede4', ink: '#1d1b16', accent: '#ff4f00' },
      sounds: false,
      weather: { enabled: false, place: '', lat: 0, lon: 0, units: 'f' },
      todo: false,
      widgets: { ...CALM_WIDGETS },
      panels: 'clear',
      layout: {},
      folderTones: {},
      calendar: { app: 'google', feeds: [] },
      pomodoro: { focus: 25, short: 5, long: 15, every: 4 },
    },
    edition: {
      enabled: true,
      size: 12,
      refreshHours: 12,
      kinds: { read: true, watch: true, podcast: true, book: true, paper: false, discuss: true, music: true },
      onDeviceAi: true,
    },
  };
}
