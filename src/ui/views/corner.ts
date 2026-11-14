// My corner: the page on the new tab that holds everything you saved from the
// web. Group it by where it came from, or let the model you connected sort it
// into topics. The logic is in shared/corner.ts; the saves live in `edSaved`.
import { getLocal, setLocal, onLocalChanged } from '../../shared/storage.ts';
import type { SavedItem } from '../../shared/edition/types.ts';
import { cornerGroups, parseSort, sortPrompt, sourceOf } from '../../shared/corner.ts';
import { h, ago, favicon, iconButton, toast } from '../dom.ts';
import { type Ctx, send } from '../ctx.ts';
import { askPicked } from './ntchat.ts';

const SAVED = 'edSaved';
// ponytail: one request sorts the newest 200 saves; sort in batches if corners grow past that.
const SORT_LIMIT = 200;

export function cornerSection(ctx: Ctx): HTMLElement {
  const wrap = h('div', { class: 'ed corner' });
  let by: 'group' | 'source' = 'source';
  let sorting: AbortController | null = null;
  let importing = false;
  const status = h('span', { class: 'ed-sub', role: 'status', 'aria-live': 'polite' });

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
        const all = await getLocal<SavedItem[]>(SAVED, []);
        await setLocal(SAVED, all.map((it) => (groups[it.id] ? { ...it, group: groups[it.id] } : it)));
      }
      status.textContent = n ? `Sorted ${n} saves.` : 'The model did not return groups. Try again, or pick another model.';
    }
    button.textContent = 'Sort with your model';
  };

  const paint = async () => {
    const items = await getLocal<SavedItem[]>(SAVED, []);
    if (ctx.signal?.aborted) return;
    const url = h('input', { class: 'text-input', type: 'url', placeholder: 'Paste a link to save it', 'aria-label': 'Link to save' });
    const add = h('form', { class: 'corner-add' }, url, h('button', { class: 'btn', type: 'submit' }, 'Save'));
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
    const sortButton = h('button', { class: 'btn', type: 'button', disabled: !items.length }, sorting ? 'Stop' : 'Sort with your model') as HTMLButtonElement;
    sortButton.addEventListener('click', () => void sort(items, sortButton));
    const head = h(
      'div',
      { class: 'ed-head' },
      h('div', {}, h('h2', { class: 'ed-name' }, 'My corner'), h('div', { class: 'ed-sub' }, items.length ? `${items.length} saved` : 'Nothing saved yet')),
      h('span', { style: { flex: '1' } }),
      status,
      importButton,
      sortButton,
    );
    const pick = (value: typeof by, label: string) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(by === value), onclick: () => ((by = value), void paint()) }, label);
    const body = h('div', {});
    if (!items.length) body.append(h('div', { class: 'ed-empty' }, 'Right-click any page, post or link and choose “Save to My corner”. It works on X, Instagram, YouTube, articles: anything with a link.'));
    for (const group of cornerGroups(items, by)) {
      const list = h('div', { class: 'ed-list' });
      for (const it of group.items) {
        list.append(
          h(
            'div',
            { class: 'ed-row' },
            favicon(it.url, it.title, 'fav sm'),
            h('div', { class: 'ed-row-body' }, h('a', { class: 'ed-title', href: it.url }, it.title), h('div', { class: 'ed-kicker' }, h('span', {}, `${by === 'group' ? sourceOf(it.url) : it.group || it.by || ''}${by === 'group' || it.group || it.by ? ', ' : ''}saved ${ago(it.savedAt)}`))),
            iconButton('trash', 'Remove', async () => {
              const all = await getLocal<SavedItem[]>(SAVED, []);
              await setLocal(SAVED, all.filter((x) => x.id !== it.id));
            }),
          ),
        );
      }
      body.append(h('section', { class: 'ed-sec' }, h('h3', { class: 'label' }, `${group.name} ${group.items.length}`), list));
    }
    wrap.replaceChildren(head, add, items.length ? h('div', { class: 'chips' }, pick('source', 'By source'), pick('group', 'By topic')) : '', body);
  };
  const off = onLocalChanged(SAVED, () => void paint());
  ctx.signal?.addEventListener('abort', off, { once: true });
  void paint();
  return wrap;
}
