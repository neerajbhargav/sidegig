// Phase 2 of docs/PLAN-2026-11-14.md: a new install starts calm, and nobody who
// installed before loses a widget or an app to the new defaults.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings, LEGACY_NEWTAB, SETTINGS_VERSION } from '../src/shared/defaults.ts';
import { LEGACY_PINNED } from '../src/shared/catalog.ts';
import { mergeSettings, migrate } from '../src/shared/storage.ts';
import { CALM_LAYOUT, COLS, resolve, type WidgetId } from '../src/shared/layout.ts';

const shownOn = (s: ReturnType<typeof defaultSettings>) => {
  const w = s.newtab.widgets;
  return [s.newtab.clock && 'clock', w.greeting && 'greeting', w.weather && 'weather', w.calendar && 'calendar', w.pomodoro && 'pomodoro', s.newtab.todo && 'todo', w.notes && 'notes', w.bookmarks && 'bookmarks', w.reading && 'reading', w.tabs && 'tabs', w.calculator && 'calculator'].filter(Boolean);
};

test('a new install shows the clock, one search box and bookmarks, and pins three apps', () => {
  const s = defaultSettings();
  assert.deepEqual(shownOn(s), ['clock', 'bookmarks']);
  assert.equal(s.newtab.widgets.brief, false);
  assert.equal(s.newtab.aiTab, true, 'Ask stays inside the one search box');
  assert.deepEqual(s.apps.map((a) => a.catalogId), ['claude', 'gmail', 'whatsapp']);
  assert.ok(s.apps.some((a) => a.catalogId === s.ai.defaultApp), 'the default assistant is pinned');
});

test('settings saved before v12 keep every widget and app the old defaults gave them', () => {
  // Stored before the change with nothing of the new tab touched: what the old first run showed.
  const untouched = mergeSettings(defaultSettings(), migrate({ version: 11 }));
  assert.deepEqual(shownOn(untouched), ['clock', 'greeting', 'weather', 'calendar', 'pomodoro', 'todo', 'notes', 'bookmarks']);
  assert.deepEqual(untouched.apps.map((a) => a.catalogId), LEGACY_PINNED);
  assert.equal(untouched.version, SETTINGS_VERSION);
  // A partial save (an old build, an import): stored switches win, missing ones take the old default.
  const partial = mergeSettings(defaultSettings(), migrate({ version: 10, newtab: { todo: false, widgets: { weather: false, calculator: true } }, apps: [{ id: 'x', name: 'X', url: 'https://x.com/', openIn: 'panel', mobile: true, badge: true, catalogId: 'x' }] }));
  assert.equal(partial.newtab.todo, false, 'what they turned off stays off');
  assert.equal(partial.newtab.widgets.weather, false);
  assert.equal(partial.newtab.widgets.calculator, true, 'what they turned on stays on');
  assert.equal(partial.newtab.widgets.calendar, true, 'what they never touched shows as before');
  assert.equal(partial.newtab.clock, true);
  assert.deepEqual(partial.apps.map((a) => a.id), ['x'], 'their app list is theirs');
});

test('a full v11 save loads exactly as it was stored', () => {
  const old = defaultSettings();
  old.version = 11;
  Object.assign(old.newtab, { clock: LEGACY_NEWTAB.clock, todo: LEGACY_NEWTAB.todo, widgets: { ...LEGACY_NEWTAB.widgets, notes: false } });
  const loaded = mergeSettings(defaultSettings(), migrate(structuredClone(old)));
  assert.deepEqual(loaded.newtab.widgets, old.newtab.widgets);
  assert.equal(loaded.newtab.todo, true);
});

test('settings already on v12 are not touched by the migration', () => {
  const calm = defaultSettings();
  const loaded = mergeSettings(defaultSettings(), migrate(structuredClone(calm)));
  assert.deepEqual(loaded.newtab.widgets, calm.newtab.widgets);
  assert.equal(loaded.apps.length, 3);
});

test('a calm desk is one centred column; anything more goes back to the packed default', () => {
  const calm: WidgetId[] = ['clock', 'search', 'bookmarks'];
  const { boxes, hidden } = resolve({}, calm);
  assert.deepEqual(hidden, []);
  assert.deepEqual(boxes, CALM_LAYOUT);
  for (const id of calm) assert.equal(boxes[id]!.x * 2 + boxes[id]!.w, COLS, `${id} is centred`);
  // Weather turned on: the packed default, search top right as before.
  const more = resolve({}, [...calm, 'weather']);
  assert.deepEqual(more.boxes.search, { x: 4, y: 0, w: 8, h: 2 });
  // A desk you arranged stays where you put it.
  const mine = resolve({ clock: { x: 0, y: 0, w: 4, h: 2 }, search: { x: 4, y: 0, w: 8, h: 2 } }, calm);
  assert.deepEqual(mine.boxes.clock, { x: 0, y: 0, w: 4, h: 2 });
});
