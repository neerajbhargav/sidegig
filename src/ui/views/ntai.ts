// The new tab's AI side: one box to ask the built-in assistant or any AI site,
// your browser's own AI first, with your recent sidegig chats underneath.
import { ext, uid } from '../../shared/api.ts';
import { setLocal } from '../../shared/storage.ts';
import { appFromCatalog } from '../../shared/defaults.ts';
import { catalogById } from '../../shared/catalog.ts';
import type { AppEntry, PendingPrompt } from '../../shared/types.ts';
import { providerOrder, type AiProvider } from '../../shared/browserai.ts';
import { detectBrowser } from '../browser.ts';
import { voiceButton } from './ntwidgets.ts';
import { play } from '../sound.ts';
import { h, ico, toast, isMac, appFavicon } from '../dom.ts';
import { chatUi, loadChats, type ChatUi } from './ntchat.ts';
import { type Ctx, openApp } from '../ctx.ts';


const appFor = (ctx: Ctx, id: string): AppEntry | undefined =>
  ctx.settings.apps.find((a) => (a.catalogId ?? a.id) === id) ?? (catalogById(id) ? appFromCatalog(id) : undefined);

/** Hand the question to an assistant: here (replacing the new tab) or in the sidebar. */
async function ask(ctx: Ctx, p: AiProvider, q: string, side: boolean) {
  const text = q.trim();
  if (side && p.appId) {
    const app = appFor(ctx, p.appId);
    if (app) {
      // The sidebar has to open inside the keypress, before anything async.
      openApp(ctx, { ...app, openIn: 'panel' });
      if (text) {
        const pending: PendingPrompt = { id: uid('p_'), appId: app.id, host: new URL(app.url).hostname, text, autoSend: true, created: Date.now() };
        void setLocal('aiPending', pending);
      }
      return;
    }
  }
  if (p.native) {
    // Built-in assistants have no address that takes a question, so it travels by clipboard.
    if (text) await navigator.clipboard.writeText(text).catch(() => undefined);
    const tab = await ext.tabs.getCurrent().catch(() => undefined);
    const url = p.newChat ?? p.home;
    if (tab?.id !== undefined && !url.startsWith('chrome-extension://')) await ext.tabs.update(tab.id, { url });
    else {
      // Aside's assistant is another extension's page: the browser blocks moving this tab there
      // (ERR_BLOCKED_BY_CLIENT) but opens it in a new tab, so open it next to this one and close this.
      await ext.tabs.create({ url, index: tab ? tab.index + 1 : undefined });
      if (tab?.id !== undefined) void ext.tabs.remove(tab.id);
    }
    if (text) toast(`Question copied. Paste it into ${p.name} with ${isMac ? '⌘V' : 'Ctrl+V'}.`);
    return;
  }
  if (!text) return void (location.href = p.home);
  if (p.ask) return void (location.href = p.ask(text));
  if (p.appId) {
    const pending: PendingPrompt = { id: uid('p_'), appId: p.appId, host: new URL(p.home).hostname, text, autoSend: true, created: Date.now() };
    await setLocal('aiPending', pending);
    location.href = p.home;
    return;
  }
  // No way to hand it over: carry it on the clipboard.
  await navigator.clipboard.writeText(text).catch(() => undefined);
  toast(`Question copied. Paste it into ${p.name} with ${isMac ? '⌘V' : 'Ctrl+V'}.`);
  location.href = p.home;
}

export interface AiParts {
  /** The question box (goes inside the page's search box). */
  box: HTMLTextAreaElement;
  /** Send: opens the chat over the page and asks. */
  send: HTMLButtonElement;
  /** Voice input for the box. */
  voice: HTMLElement | null;
  /** The model and effort menus, for the box's bar. */
  pickers: HTMLElement;
  /** Ask the same question on another assistant's site: small icons in the search bar. */
  elsewhere: HTMLElement;
  /** Under the box: recent chats, and asking elsewhere. */
  below: HTMLElement;
  /** The conversation, shown over the page once you ask. */
  chat: ChatUi;
}

/**
 * The AI side of the new tab: a chat built into the browser (your models, your
 * keys or plan, tools that read your tabs). Asking ChatGPT, Claude, Gemini or
 * the browser's own assistant on their sites is still a click away.
 */
export async function aiParts(ctx: Ctx, onHome: () => void): Promise<AiParts> {
  const chat = await chatUi(ctx, { where: 'newtab' });
  const box = h('textarea', { class: 'ai-input', rows: 1, placeholder: 'Ask anything', spellcheck: 'true', 'aria-label': 'Ask AI' });
  const send = h('button', { class: 'ask-go round', type: 'button', title: 'Ask', 'aria-label': 'Ask' }, ico('send', 20));
  const fire = () => {
    const q = box.value.trim();
    if (!q) return chat.open();
    box.value = '';
    grow();
    void chat.send(q);
  };
  send.addEventListener('click', fire);
  const grow = () => {
    box.style.height = 'auto';
    box.style.height = `${Math.min(220, box.scrollHeight)}px`;
  };
  box.addEventListener('input', grow);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      fire();
    } else if (e.key === 'Tab' && !e.shiftKey && !box.value) {
      e.preventDefault();
      onHome();
    }
  });

  // Recent chats, then asking an assistant on its own site (no setup needed).
  const native = await detectBrowser();
  const providers = providerOrder(native.provider, ctx.settings.ai.defaultApp).slice(0, 6);
  const recent = (await loadChats()).slice(0, 4);
  // Recent chats drop down under the box while it has focus, like a search menu;
  // nothing floats over the desk the rest of the time.
  const below = recent.length
    ? h(
        'section',
        { class: 'nt-ai nt-card' },
        h(
          'div',
          { class: 'ai-sec ai-recent' },
          h('div', { class: 'cc-group' }, 'Recent chats'),
          recent.map((c) => h('button', { type: 'button', class: 'cv-recent', onclick: () => (chat.open(), void loadInto(chat, c.id)) }, h('span', {}, c.title), h('span', { class: 'cc-opt-n' }, new Date(c.updated).toLocaleDateString()))),
        ),
      )
    : h('span', { hidden: true });
  const elsewhere = h(
    'div',
    { class: 'ai-elsewhere-bar', role: 'group', 'aria-label': 'Ask on another assistant' },
    h('span', { class: 'ai-to-label' }, 'Ask on'),
    providers.map((p) =>
      h(
        'button',
        { type: 'button', class: 'ai-key', title: p.native ? `${p.name}, built into ${native.browser}` : `Ask on ${p.name}`, 'aria-label': `Ask on ${p.name}`, onclick: (e: MouseEvent) => (play('send'), void ask(ctx, p, box.value, e.metaKey || e.ctrlKey)) },
        appFavicon({ id: p.id, catalogId: p.id, url: p.home.startsWith('http') ? p.home : 'https://aside.com', name: p.name }, 'fav xs'),
      ),
    ),
  );
  return { box, send, voice: voiceButton(box, grow), pickers: chat.pickerBar(), elsewhere, below, chat };
}

/** Open a saved chat in the chat view. */
async function loadInto(chat: ChatUi, id: string) {
  const c = (await loadChats()).find((x) => x.id === id);
  if (c) chat.load(c);
}
