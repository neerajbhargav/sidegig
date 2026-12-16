// My corner: the page on the new tab that holds everything you saved from the
// web. Folders by where it came from, or by the topics the model you connected
// sorted it into; a row of pills to pick one; the saves as a masonry of their
// own pictures, or as a list. The logic is in shared/corner.ts; the saves live
// in `edSaved`. Design: plan 2026-11-14 phase 3, owner refs 08, 12, 17, 18, 26.
import { getLocal, setLocal, onLocalChanged } from '../../shared/storage.ts';
import type { SavedItem } from '../../shared/edition/types.ts';
import { cornerGroups, parseSort, sortPrompt, sourceOf, splitPost } from '../../shared/corner.ts';
import { h, ago, favicon, ico, iconButton, toast } from '../dom.ts';
import { type Ctx, send } from '../ctx.ts';
import { askPicked } from './ntchat.ts';
import { folderTone } from './ntdash.ts';

const SAVED = 'edSaved';
// ponytail: one request sorts the newest 200 saves; sort in batches if corners grow past that.
const SORT_LIMIT = 200;
/** Folders drawn on the shelf; every folder is also a pill. */
const SHELF = 6;

type By = 'group' | 'source';
type View = 'grid' | 'list';
const pref = <T extends string>(key: string, allowed: T[], fallback: T): T => {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* optional preference */
  }
};
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A saved thing's picture; a picture that fails to load leaves the card as text. */
function picture(src: string, cls: string): HTMLImageElement {
  return h('img', {
    class: cls,
    src,
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    referrerpolicy: 'no-referrer',
    onerror: (e: Event) => {
      const img = e.target as HTMLElement;
      img.closest('.has-pic')?.classList.remove('has-pic');
      img.remove();
    },
  });
}

/** A folder: its first saves peek out of the pocket, their own pictures where they have one. */
function folderArt(items: SavedItem[], tone: string): HTMLElement {
  const papers = items.slice(0, 3).map((it) => (it.image ? h('span', { class: 'fold-paper has-pic' }, picture(it.image, '')) : h('span', { class: 'fold-paper' }, favicon(it.url, it.title, 'fav'))));
  return h('span', { class: 'fold-art', 'aria-hidden': 'true', dataset: { tone } }, h('span', { class: 'fold-back' }), h('span', { class: 'fold-papers', dataset: { n: String(papers.length) } }, papers), h('span', { class: 'fold-front' }));
}

export function cornerSection(ctx: Ctx): HTMLElement {
  // Loading: the masonry's shape, quiet, until the saves are read.
  const wrap = h('div', { class: 'ed corner', 'aria-busy': 'true' }, h('div', { class: 'corner-skel', 'aria-hidden': 'true' }, Array.from({ length: 6 }, () => h('span', {}))));
  let by: By = pref('sidegig.cornerBy', ['source', 'group'], 'source');
  let view: View = pref('sidegig.cornerView', ['grid', 'list'], 'grid');
  /** The folder on show; '' is everything. */
  let open = '';
  let sorting: AbortController | null = null;
  let importing = false;
  const status = h('span', { class: 'corner-status', role: 'status', 'aria-live': 'polite' });

  const sort = async (items: SavedItem[], button: HTMLButtonElement) => {
    if (sorting) return sorting.abort();
    sorting = new AbortController();
    ctx.signal?.addEventListener('abort', () => sorting?.abort(), { once: true });
    button.textContent = 'Stop';
    status.textContent = 'Sorting…';
    const batch = items.slice(0, SORT_LIMIT);
    let answer = '';
    const result = await askPicked(sortPrompt(batch), (text) => (answer = text), sorting.signal);
    sorting = null;
    if (result === 'no-model') status.textContent = 'Connect a model first: open Ask on the desk, then Connect a model.';
    else if (result) status.textContent = result;
    else {
      const groups = parseSort(answer, batch);
      const n = Object.keys(groups).length;
      if (n) {
        by = 'group';
        open = '';
        keep('sidegig.cornerBy', by);
        const all = await getLocal<SavedItem[]>(SAVED, []);
        await setLocal(SAVED, all.map((it) => (groups[it.id] ? { ...it, group: groups[it.id] } : it)));
      }
      status.textContent = n ? `Sorted ${n} saves.` : 'The model did not return groups. Try again, or pick another model.';
    }
    button.textContent = 'Sort with your model';
  };

  const remove = (it: SavedItem) => async () => {
    const all = await getLocal<SavedItem[]>(SAVED, []);
    await setLocal(SAVED, all.filter((x) => x.id !== it.id));
  };

  /** The line under a save: its site's icon, who posted it (or the site), and when you saved it. */
  const meta = (it: SavedItem, author: string) => h('div', { class: 'corner-meta' }, favicon(it.url, it.title, 'fav sm'), h('span', { class: 'corner-src' }, author || sourceOf(it.url)), h('span', { class: 'corner-when' }, `saved ${ago(it.savedAt)}`));

  /** Grid: the picture leads; a post without one is its own words, set large. */
  const card = (it: SavedItem) => {
    const { by: author, text } = splitPost(it.url, it.title);
    return h(
      'article',
      { class: `corner-card${it.image ? ' has-pic' : ''}` },
      h('a', { class: 'corner-hit', href: it.url }, it.image ? picture(it.image, 'corner-pic') : null, h('span', { class: 'corner-text' }, text)),
      meta(it, author),
      iconButton('trash', 'Remove', remove(it)),
    );
  };

  /** List: one line each, a small picture or the site's icon first. */
  const row = (it: SavedItem) => {
    const { by: author, text } = splitPost(it.url, it.title);
    return h(
      'article',
      { class: `corner-row${it.image ? ' has-pic' : ''}` },
      h('span', { class: 'corner-thumb', 'aria-hidden': 'true' }, it.image ? picture(it.image, 'corner-thumb-pic') : favicon(it.url, it.title, 'fav')),
      h('div', { class: 'corner-row-body' }, h('a', { class: 'corner-hit', href: it.url }, h('span', { class: 'corner-text' }, text)), meta(it, author)),
      iconButton('trash', 'Remove', remove(it)),
    );
  };

  const seg = <T extends string>(label: string, options: [T, string][], value: T, pick: (v: T) => void) =>
    h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => pick(v) }, text)));

  const paint = async () => {
    let items: SavedItem[];
    try {
      items = await getLocal<SavedItem[]>(SAVED, []);
    } catch {
      if (ctx.signal?.aborted) return;
      wrap.removeAttribute('aria-busy');
      wrap.replaceChildren(h('div', { class: 'corner-empty', role: 'alert' }, h('p', { class: 'nt-empty' }, 'Your saves could not be read.'), h('button', { class: 'btn', type: 'button', onclick: () => void paint() }, 'Try again')));
      return;
    }
    if (ctx.signal?.aborted) return;
    const groups = cornerGroups(items, by);
    if (open && !groups.some((g) => g.name === open)) open = '';
    const shown = open ? (groups.find((g) => g.name === open)?.items ?? []) : items;

    const url = h('input', { class: 'text-input', type: 'url', placeholder: 'Paste a link to save it', 'aria-label': 'Link to save' });
    const add = h('form', { class: 'corner-add' }, h('span', { class: 'corner-add-ico' }, ico('link', 20)), url, h('button', { class: 'btn', type: 'submit' }, 'Save'));
    add.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = url.value.trim();
      if (!/^https?:\/\//.test(value)) return toast('That doesn’t look like a link');
      void send({ type: 'save-link', url: value, title: '' });
    });
    const importButton = h('button', { class: 'btn', type: 'button', disabled: importing, title: 'Opens your X bookmarks page and reads it. Nothing is sent anywhere.' }, 'Import from X') as HTMLButtonElement;
    importButton.addEventListener('click', async () => {
      importing = importButton.disabled = true;
      status.textContent = 'Reading your X bookmarks. Leave the X tab in front until it closes.';
      const r = (await send({ type: 'import-x' }).catch(() => null)) as { ok: boolean; added: number; found: number; message?: string } | null;
      status.textContent = !r ? 'The import stopped.' : r.ok ? `Read ${r.found} bookmarks from X: ${r.added} new.` : (r.message ?? 'The import stopped.');
      importing = false;
      void paint();
    });
    const sortButton = h('button', { class: 'btn', type: 'button' }, sorting ? 'Stop' : 'Sort with your model') as HTMLButtonElement;
    sortButton.addEventListener('click', () => void sort(items, sortButton));

    // A two-tone head: the page's name in ink, what is in it in grey.
    const head = h(
      'div',
      { class: 'corner-head' },
      h('h2', { class: 'corner-title' }, open || 'My corner', h('span', {}, open ? ` ${count(shown.length, 'save')}` : items.length ? ` ${count(items.length, 'save')} in ${count(groups.length, 'folder')}` : ' nothing saved yet')),
      h('div', { class: 'corner-tools' }, add, items.length ? [importButton, sortButton] : null),
      status,
    );
    wrap.removeAttribute('aria-busy');
    if (!items.length) {
      wrap.replaceChildren(head, h('div', { class: 'corner-empty' }, folderArt([], folderTone(ctx, 'corner:')), h('p', { class: 'nt-empty' }, 'Right-click any page, post or link and choose “Save to My corner”, or paste a link above.'), importButton));
      return;
    }

    const pick = (name: string) => () => {
      open = name;
      void paint();
    };
    const shelf = open
      ? null
      : h(
          'div',
          { class: 'corner-folders' },
          groups.slice(0, SHELF).map((g) =>
            h('button', { type: 'button', class: 'corner-folder', 'aria-label': `${g.name}, ${count(g.items.length, 'save')}`, onclick: pick(g.name) }, folderArt(g.items, folderTone(ctx, `corner:${g.name}`)), h('span', { class: 'corner-folder-name' }, g.name), h('span', { class: 'corner-folder-n' }, count(g.items.length, 'save'))),
          ),
        );
    const pill = (name: string, label: string, n: number) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(open === name), onclick: pick(name) }, label, h('span', { class: 'corner-n' }, String(n)));
    const bar = h(
      'div',
      { class: 'corner-bar' },
      h('div', { class: 'corner-pills', role: 'group', 'aria-label': 'Folders' }, pill('', 'All', items.length), groups.map((g) => pill(g.name, g.name, g.items.length))),
      seg<By>('Make folders', [['source', 'By source'], ['group', 'By topic']], by, (v) => {
        by = v;
        open = '';
        keep('sidegig.cornerBy', v);
        void paint();
      }),
      seg<View>('Show saves as', [['grid', 'Grid'], ['list', 'List']], view, (v) => {
        view = v;
        keep('sidegig.cornerView', v);
        void paint();
      }),
    );
    const body = view === 'grid' ? h('div', { class: 'corner-grid' }, shown.map(card)) : h('div', { class: 'corner-list' }, shown.map(row));
    wrap.replaceChildren(head, shelf ?? '', bar, body);
  };
  const off = onLocalChanged(SAVED, () => void paint());
  ctx.signal?.addEventListener('abort', off, { once: true });
  void paint();
  return wrap;
}
