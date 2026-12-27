// The code panel of the examples: it shows the code that decides what the notes do, and runs
// it again every time you change it. No dependencies and no framework, so every example can
// use it, whatever it is built with: a textarea lying over a highlighted copy of its own text.
//
//   const panel = createLiveCode({
//     title: 'What the drums do',
//     code: "player.on('kick', () => blocks[0].jump())",
//     names: [{ name: 'player', about: 'the MidiPlayer' }, { name: 'blocks', about: 'one per drum' }],
//     start: ({ report }) => {
//       const scope = player.scope({ onError: report });     // everything the code subscribes to
//       return { values: { player: scope, blocks }, dispose: () => scope.dispose() };
//     },
//   });
//
// `start` is called before every run and says what the code can see; its `dispose` undoes one
// run before the next begins. Code that fails to compile, or throws while starting, is not
// applied: the last version that worked keeps running and the error is shown under the editor.
// Besides its names the code gets `onCleanup(fn)`, for what it has to undo itself (a timer, a
// listener on the window): `fn` is called before the next run.
//
// An edit is saved before it runs, so one that never ends (`while (true) {}`) would freeze the
// page on every later visit. A mark in storage prevents that. Every tab that runs an edit and
// shows keeps one under a name of its own and writes the time into it once a second. A tab that
// hangs can do neither that nor take its mark away, so its mark stays and grows old. A visit that
// finds an old mark knows that an edit did not end well: it shows the edit without running it
// and leaves it to the visitor to press Run. A mark that is still fresh may belong to a second
// window that is doing fine: the visit runs the original code until it has seen that mark
// renewed or taken away, which takes a second, and holds the edit back if neither happens. And a
// page opened with "?reset" or "#reset" in its address forgets the saved edit altogether.
//
// What a mark cannot tell apart: a tab that hangs from one that the browser or the system took
// down without a word, and from one that is well but did not get to renew its mark for five
// seconds. In all three the edit is held back, which costs one press on Run. An edit that gets
// stuck while its tab is hidden leaves no mark at all, since a hidden tab keeps none: "?reset" is
// the way out then.

const KEYWORDS = new Set(
  'async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield'.split(
    ' ',
  ),
);
const TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?|`(?:\\[\s\S]|[^`\\])*`?)|(\b(?:0[xX][\da-fA-F]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)|([A-Za-z_$][\w$]*)|([\s\S])/g;
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escape = (text) => text.replace(/[&<>]/g, (character) => ESCAPES[character]);

/** The source as HTML, with a class on comments, strings, numbers, keywords and known names. */
export function highlight(source, names = new Set()) {
  let html = '';
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(source); match; match = TOKEN.exec(source)) {
    const [text, comment, string, number, word] = match;
    if (comment) html += `<i class="lc-comment">${escape(text)}</i>`;
    else if (string) html += `<i class="lc-string">${escape(text)}</i>`;
    else if (number) html += `<i class="lc-number">${text}</i>`;
    else if (word && KEYWORDS.has(word)) html += `<i class="lc-keyword">${word}</i>`;
    else if (word && names.has(word)) html += `<i class="lc-name">${word}</i>`;
    else html += escape(text);
  }
  return html;
}

// `new AsyncFunction(...)` puts the code on the third line of the function it makes.
const AsyncFunction = (async () => {}).constructor;
const HEADER_LINES = 2;
const SOURCE_NAME = 'live-code.js';

/** "line 4: kick is not defined", as far as the browser tells where it happened. */
export function describeError(error) {
  const message = error instanceof Error ? `${error.name === 'Error' ? '' : `${error.name}: `}${error.message}` : String(error);
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : '';
  const place = stack.match(new RegExp(`${SOURCE_NAME.replace('.', '\\.')}:(\\d+)(?::\\d+)?`));
  const line = place ? Number(place[1]) - HEADER_LINES : 0;
  return line > 0 ? `Line ${line}: ${message}` : message;
}

function hash(text) {
  let value = 5381;
  for (let i = 0; i < text.length; i++) value = ((value << 5) + value + text.charCodeAt(i)) | 0;
  return String(value);
}

function remembered(key, base) {
  if (!key) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    // Edits made to an older version of the example's code would no longer fit it.
    return saved && saved.base === hash(base) && typeof saved.code === 'string' ? saved.code : null;
  } catch {
    return null;
  }
}

function remember(key, base, code) {
  if (!key) return;
  if (code !== base) dropped.delete(key);
  try {
    if (code === base) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ base: hash(base), code }));
  } catch {
    // Private windows and blocked storage: the edit simply lasts until the page is closed.
  }
}

// Next to a saved edit: one mark for every tab in which an edit is running right now, each
// under the key with this and a name of the tab's own added. What it holds is the time at which
// the tab last wrote it.
const MARK = ':running:';
// How often a tab renews its mark, in milliseconds.
const BEAT = 1000;
// A mark this old belongs to a tab that hangs, or that is gone without having taken it away.
// Well above BEAT: a tab that is busy with a model or a shader for a moment renews late.
const STALE = 5000;
// A clock that was set back leaves marks from the future. They are as good as old.
const isStale = (time) => !(Math.abs(Date.now() - time) <= STALE);

/** The marks under this key, without the tab's own: [{ name, time }]. */
function marksOf(key, own = '') {
  const found = [];
  if (!key) return found;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(key + MARK) && name !== own) found.push({ name, time: Number(localStorage.getItem(name)) });
    }
  } catch {
    // Without storage no edit is saved either, so there is nothing to guard.
  }
  return found;
}

/** Writes the time into the mark of that name, or takes the mark away. */
function mark(name, on) {
  if (!name) return;
  try {
    if (on) localStorage.setItem(name, String(Date.now()));
    else localStorage.removeItem(name);
  } catch {
    // As above.
  }
}

let resetAsked = null; // null until the address has been looked at
const cleared = new Set(); // storage keys that were emptied because the address asked for it
const dropped = new Set(); // those of them that held an edit, until another one is saved

/**
 * Whether the page was opened with "?reset" or "#reset" in its address: the way to get rid of a
 * saved edit without the editor. The word is taken out of the address once it has been seen,
 * so that edits made from then on are still there after a reload.
 */
function askedToReset() {
  if (resetAsked !== null) return resetAsked;
  resetAsked = false;
  try {
    const url = new URL(location.href);
    resetAsked = url.searchParams.has('reset') || url.hash === '#reset';
    if (resetAsked) {
      url.searchParams.delete('reset');
      if (url.hash === '#reset') url.hash = '';
      history.replaceState(history.state, '', url);
    }
  } catch {
    // An address that cannot be read or rewritten (a sandboxed frame): nothing was asked.
  }
  return resetAsked;
}

/** The saved edit, or null. Asked for once per panel, when it is made. */
function savedEdit(key, base) {
  if (key && askedToReset() && !cleared.has(key)) {
    cleared.add(key);
    if (remembered(key, base) !== null) dropped.add(key);
    remember(key, base, base);
    for (const entry of marksOf(key)) mark(entry.name, false);
  }
  return remembered(key, base);
}

// A phone or a tablet: focus in the editor brings up the keyboard, which covers what the code does.
const touchFirst = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// A tab that hangs cannot be sent to another address, hence "close its tab" in both.
const HELD =
  'Not applied: this code did not finish last time. Press Run to try it again. ' +
  'Should a saved edit ever keep the page from opening: close its tab, then open the page with ?reset at the end of its address.';
const KEPT =
  'Your edit is kept in this browser. Reset brings the original back. ' +
  'Should an edit ever freeze the page: close its tab, then open the page with ?reset at the end of its address.';
const DOUBTED = 'One moment: your edit also runs in another window. It starts here as soon as that window answers.';
const DROPPED = 'The saved edit was dropped. Running the original code.';
const CLEANUP = {
  name: 'onCleanup',
  about: 'onCleanup(fn): fn is called before the code runs again. For what you have to undo yourself: a timer, a listener on the window',
};

const STYLE = `
.livecode-toggle, .livecode { --lc-wire: var(--wire, #ff69b4); --lc-amber: var(--amber, #ffd23f); --lc-ink: var(--ink, #f3e9ff); --lc-dim: var(--dim, #a892c4); --lc-line: var(--line, rgba(255, 105, 180, 0.28)); }
.livecode-toggle { position: fixed; z-index: 30; top: 12px; left: 12px; padding: 7px 14px; border: 1px solid var(--lc-line); border-radius: 4px; background: rgba(16, 2, 34, 0.82); color: var(--lc-ink); font: inherit; letter-spacing: 0.04em; cursor: pointer; backdrop-filter: blur(6px); }
.livecode-toggle:hover, .livecode-toggle[aria-expanded='true'] { border-color: var(--lc-wire); color: var(--lc-wire); }
.livecode-toggle .lc-dot { display: inline-block; width: 7px; height: 7px; margin-right: 8px; border-radius: 50%; background: #5df2a8; vertical-align: 1px; }
.livecode-toggle[data-state='error'] .lc-dot { background: #ff5c5c; }
.livecode-toggle[data-state='held'] .lc-dot { background: var(--lc-amber); }
.livecode-toggle[data-edited] .lc-edited { display: inline; }
.livecode-toggle .lc-edited { display: none; margin-left: 2px; color: var(--lc-amber); }
.livecode-toggle .lc-said { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.livecode { position: fixed; z-index: 29; top: 56px; left: 12px; bottom: var(--livecode-bottom, 92px); width: min(520px, calc(100vw - 24px)); display: flex; flex-direction: column; border: 1px solid var(--lc-line); border-radius: 6px; background: rgba(13, 1, 28, 0.9); color: var(--lc-ink); backdrop-filter: blur(10px); box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); overflow: hidden; }
.livecode[hidden] { display: none; }
.livecode > * { flex: none; }
.livecode header { display: flex; align-items: center; gap: 8px; padding: 10px 12px 8px; border-bottom: 1px solid var(--lc-line); }
.livecode h2 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
.livecode header button, .livecode .lc-run { padding: 4px 10px; border: 1px solid var(--lc-line); border-radius: 3px; background: none; color: var(--lc-dim); font: inherit; font-size: 13px; cursor: pointer; }
.livecode header button:hover:not(:disabled), .livecode .lc-run:hover { border-color: var(--lc-wire); color: var(--lc-ink); }
.livecode header button:disabled { opacity: 0.4; cursor: default; }
.livecode .lc-intro { margin: 0; padding: 8px 12px 0; color: var(--lc-dim); font-size: 13.5px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.livecode .lc-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; padding: 8px 12px 0; font-size: 13px; color: var(--lc-dim); }
.livecode .lc-presets span { margin-right: 2px; text-transform: uppercase; letter-spacing: 0.08em; font-size: 11.5px; }
.livecode .lc-presets button { padding: 3px 9px; border: 1px solid var(--lc-line); border-radius: 999px; background: none; color: var(--lc-ink); font: inherit; font-size: 13px; cursor: pointer; }
.livecode .lc-presets button:hover { border-color: var(--lc-wire); color: var(--lc-wire); }
.livecode .lc-editor { position: relative; flex: 1 1 0; min-height: 120px; margin: 10px 0 0; border-top: 1px solid var(--lc-line); border-bottom: 1px solid var(--lc-line); background: rgba(0, 0, 0, 0.35); }
.livecode .lc-editor pre, .livecode .lc-editor textarea { position: absolute; inset: 0; margin: 0; padding: 12px; border: 0; font: 13px/1.55 ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace; font-variant-ligatures: none; letter-spacing: 0; tab-size: 2; white-space: pre; overflow-wrap: normal; }
.livecode .lc-editor pre { overflow: hidden; color: var(--lc-ink); pointer-events: none; }
.livecode .lc-editor textarea { width: 100%; height: 100%; resize: none; overflow: auto; background: transparent; color: transparent; caret-color: var(--lc-amber); outline: none; }
.livecode .lc-editor textarea::selection { background: rgba(255, 105, 180, 0.32); }
.livecode .lc-editor:focus-within { box-shadow: inset 0 0 0 1px var(--lc-amber); }
.livecode i { font-style: normal; }
.livecode .lc-comment { color: #8a78a8; }
.livecode .lc-string { color: #ffd23f; }
.livecode .lc-number { color: #7ee0c8; }
.livecode .lc-keyword { color: #ff8fc9; }
.livecode .lc-name { color: #9fd0ff; }
.livecode .lc-foot { display: flex; align-items: flex-start; gap: 10px; padding: 6px 12px 5px; }
.livecode .lc-status { flex: 1; min-width: 0; margin: 0; padding: 4px 0; font-size: 13px; color: #5df2a8; }
.livecode .lc-status[data-state='error'], .livecode .lc-status[data-state='held'] { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 5.5em; overflow: auto; }
.livecode .lc-status[data-state='error'] { color: #ff8f8f; }
.livecode .lc-status[data-state='held'] { color: var(--lc-amber); }
.livecode .lc-hint { margin: 0; padding: 0 12px 7px; font-size: 12px; line-height: 1.35; color: var(--lc-dim); }
.livecode .lc-names { flex: 0 1 auto; min-height: 31px; max-height: 40%; overflow: auto; border-top: 1px solid var(--lc-line); font-size: 13px; }
.livecode .lc-names summary { padding: 7px 12px; color: var(--lc-dim); letter-spacing: 0.04em; cursor: pointer; }
.livecode .lc-names summary:hover, .livecode .lc-names[open] summary { color: var(--lc-ink); }
.livecode .lc-names dl { margin: 0; padding: 0 12px 10px; display: grid; grid-template-columns: max-content 1fr; gap: 3px 12px; }
.livecode .lc-names dt { font: 12.5px/1.5 ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace; color: #9fd0ff; }
.livecode .lc-names dd { margin: 0; color: var(--lc-dim); line-height: 1.45; }
.livecode .lc-names p { margin: 0; padding: 0 12px 10px; color: var(--lc-dim); line-height: 1.45; }
@media (max-width: 720px) {
  .livecode { top: auto; left: 0; right: 0; bottom: 0; width: auto; height: min(62vh, 520px); border-radius: 10px 10px 0 0; border-width: 1px 0 0; }
  /* A narrow sheet: an intro that does not fit in one line there takes a second one, and is not cut off. */
  .livecode .lc-intro { white-space: normal; }
}
/* Below 16 pixels, Safari on a phone zooms into a field when it gets the focus. */
@media (max-width: 720px), (pointer: coarse) {
  .livecode .lc-editor pre, .livecode .lc-editor textarea { font-size: 16px; }
}
/* No keyboard to press Tab or Escape on: the line stays for screen readers, which may come with one. */
@media (any-hover: none) and (any-pointer: coarse) {
  .livecode .lc-hint { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
`;

function addStyle() {
  if (document.querySelector('style[data-livecode]')) return;
  const style = document.createElement('style');
  style.dataset.livecode = '';
  style.textContent = STYLE;
  document.head.append(style);
}

const element = (tag, properties = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};

/**
 * @param {object} options
 * @param {string} options.code The code to start from.
 * @param {(tools: { report: (error: unknown) => void }) => { values: Record<string, unknown>, dispose?: () => void }} options.start
 *   Called before every run. `values` are the names the code can use; `dispose` undoes the run.
 * @param {string} [options.title]
 * @param {string} [options.intro] One line above the editor. What does not fit is cut off; on a narrow screen
 *   it takes a second line instead.
 * @param {{ name: string, about: string }[]} [options.names] What the code can use. Listed under the editor, folded away
 *   until asked for. `onCleanup` is added to them.
 * @param {{ label: string, code: string }[]} [options.presets] Other versions to try, offered as buttons.
 * @param {string} [options.storageKey] Remembers edits in this browser under this key (and, under the key with
 *   ":running:" and a name of the tab's own added, that one is running there).
 * @param {boolean} [options.open] Whether the panel starts open. Default false.
 * @param {HTMLElement} [options.parent] Where the panel and its button go, as its first children. Default `document.body`.
 * @param {number} [options.delay] Milliseconds of quiet after a keystroke before running. Default 350.
 */
export function createLiveCode(options) {
  const { start, title = 'The code behind this', intro = '', names = [], presets = [], storageKey = '', parent = document.body, delay = 350 } = options;
  const original = options.code.replace(/\r\n/g, '\n').trim() + '\n';
  const listed = [...names, CLEANUP];
  const known = new Set(listed.map((entry) => entry.name));
  addStyle();

  const id = `livecode-${Math.random().toString(36).slice(2, 8)}`;
  // What the dot says with its colour, in words, for those who do not see it.
  const said = element('span', { className: 'lc-said' });
  const toggle = element('button', { type: 'button', className: 'livecode-toggle' }, [
    element('span', { className: 'lc-dot' }),
    'Edit the code',
    element('span', { className: 'lc-edited', textContent: ' (edited)' }),
    said,
  ]);
  toggle.setAttribute('aria-controls', id);
  const runButton = element('button', { type: 'button', className: 'lc-run', textContent: 'Run' });
  runButton.title = 'Run the code again (Control Enter)';
  const resetButton = element('button', { type: 'button', textContent: 'Reset' });
  const copyButton = element('button', { type: 'button', textContent: 'Copy' });
  const closeButton = element('button', { type: 'button', textContent: 'Close' });
  const pre = element('pre');
  pre.setAttribute('aria-hidden', 'true');
  const textarea = element('textarea', { spellcheck: false, autocapitalize: 'off', autocomplete: 'off', wrap: 'off' });
  textarea.setAttribute('autocorrect', 'off');
  textarea.setAttribute('aria-label', `${title}. JavaScript, runs as you type.`);
  textarea.setAttribute('aria-describedby', `${id}-hint`);
  const status = element('p', { className: 'lc-status' });
  status.setAttribute('role', 'status');
  // Folded away until asked for: the room is the code's.
  const legend = element('details', { className: 'lc-names' }, [
    element('summary', { textContent: 'What you can use' }),
    element(
      'dl',
      {},
      listed.flatMap((entry) => [element('dt', { textContent: entry.name }), element('dd', { textContent: entry.about })]),
    ),
    ...(storageKey ? [element('p', { textContent: KEPT })] : []),
  ]);
  // Space opens and closes the list. It is not also the page's shortcut for play and pause.
  legend.addEventListener('keydown', (event) => {
    if (event.key === ' ') event.stopPropagation();
  });
  const presetButtons = presets.map((preset) => element('button', { type: 'button', textContent: preset.label }));
  const panel = element('section', { className: 'livecode', id, hidden: true }, [
    element('header', {}, [element('h2', { textContent: title }), resetButton, copyButton, closeButton]),
    ...(intro ? [element('p', { className: 'lc-intro', textContent: intro, title: intro })] : []),
    ...(presets.length ? [element('p', { className: 'lc-presets' }, [element('span', { textContent: 'Try' }), ...presetButtons])] : []),
    element('div', { className: 'lc-editor' }, [pre, textarea]),
    element('div', { className: 'lc-foot' }, [status, runButton]),
    // Tab is taken by the editor, so the way out of it has to be in sight.
    element('p', {
      className: 'lc-hint',
      id: `${id}-hint`,
      textContent: 'Tab indents. Esc leaves the editor. Ctrl+Enter runs the code at once.',
    }),
    legend,
  ]);
  panel.setAttribute('aria-label', title);
  // First in the parent, as on screen: the button is drawn in the top left corner, so it is also the first Tab stop.
  parent.prepend(toggle, panel);

  // ---- running the code

  let current = null; // { dispose } of the run that is live
  let applied = ''; // the source of that run
  let lastGood = '';
  let token = 0;
  let disposed = false;
  let held = false; // the saved edit is shown but not run: a tab that ran an edit hangs, or is gone without a word
  let dead = []; // the names of the marks that say so. They stay until the visitor has decided about the edit
  let doubted = []; // marks of other tabs that are still fresh, as { name, time }: the edit waits for them to be renewed
  let watching = 0; // the timer that looks at them again
  let note = null; // { state, text }: what became of the saved edit, to be said again when the page has the code run again
  let leaving = false; // between pagehide and pageshow
  let beat = 0; // the timer that renews this tab's own mark
  const ownMark = storageKey ? `${storageKey}${MARK}${id.slice(id.indexOf('-') + 1)}` : '';

  const show = (state, text) => {
    status.dataset.state = state;
    status.textContent = text;
    toggle.dataset.state = state;
    said.textContent = state === 'error' ? ', has an error' : state === 'held' ? ', not applied' : '';
    toggle.title = state === 'ok' ? '' : text;
  };

  /**
   * Keeps this tab's mark in storage in step with what is going on. It is there, and renewed
   * once a second, while an edit runs in a tab that shows, and it is taken away when the page is
   * left or hidden. A tab that hangs never gets that far and renews nothing, so its mark stays
   * and grows old: whatever the edit got stuck in, at once or in a callback much later. A hidden
   * tab runs no frames, and phones drop such tabs without a word: those must not look as if they
   * had died.
   */
  const guard = () => {
    const showing = !leaving && document.visibilityState !== 'hidden';
    const on = showing && current !== null && applied !== original;
    mark(ownMark, on);
    if (on && !beat) beat = setInterval(guard, BEAT);
    if (!on && beat) {
      clearInterval(beat);
      beat = 0;
    }
  };
  /** The visitor has decided about an edit that was held back, or waited for: the marks that held it are done with. */
  const release = () => {
    held = false;
    doubted = [];
    clearTimeout(watching);
    for (const name of dead.splice(0)) mark(name, false);
  };
  const onPageHide = () => {
    leaving = true;
    guard();
  };
  const onPageShow = () => {
    leaving = false;
    guard();
  };
  document.addEventListener('visibilitychange', guard);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);

  const stop = () => {
    const run = current;
    current = null;
    if (!run) return;
    for (const cleanup of run.cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch (error) {
        console.error(error);
      }
    }
  };

  /** Starts `source`. Resolves to true once its top level has finished without throwing. */
  const launch = async (source, compiled, mine) => {
    const run = { cleanups: [] };
    let reported = false;
    const report = (error) => {
      // An error inside a callback: the rest keeps running, and the first one is shown.
      if (mine !== token || reported) return;
      reported = true;
      console.error(error);
      show('error', `While running: ${describeError(error)}`);
    };
    try {
      const context = start({ report });
      if (context.dispose) run.cleanups.push(context.dispose);
      current = run;
      applied = source;
      // Before the code gets to run: if it never comes back, the mark is what the next visit finds.
      guard();
      const onCleanup = (cleanup) => void run.cleanups.push(cleanup);
      await compiled(...names.map((entry) => context.values[entry.name]), onCleanup);
      return true;
    } catch (error) {
      if (mine === token) {
        console.error(error);
        show('error', describeError(error));
      }
      return false;
    }
  };

  const compile = (source) => new AsyncFunction(...names.map((entry) => entry.name), 'onCleanup', `${source}\n//# sourceURL=${SOURCE_NAME}`);

  /** Compiles and runs the editor's text. What fails to start is rolled back to what last worked. */
  const run = async () => {
    if (disposed) return;
    const source = textarea.value;
    const mine = ++token;
    // Whoever gets here has typed, or pressed Run, Reset or a preset: the edit is no longer held back.
    release();
    let compiled;
    try {
      compiled = compile(source);
    } catch (error) {
      show('error', `Not applied. ${describeError(error)}`);
      guard();
      return;
    }
    stop();
    show('ok', 'Running');
    const worked = await launch(source, compiled, mine);
    if (mine !== token || disposed) return;
    if (worked) {
      lastGood = source;
      return;
    }
    // It threw before it was set up: take down whatever it did manage to start.
    stop();
    guard();
    if (lastGood && lastGood !== source) {
      const message = status.textContent;
      await launch(lastGood, compile(lastGood), mine);
      if (mine === token) show('error', `Not applied. ${message}`);
    }
  };

  /** Runs the original code and leaves the saved edit in the editor: for the visitor to run, or until the doubt is gone. */
  const hold = async () => {
    const mine = ++token;
    stop();
    if (await launch(original, compile(original), mine)) lastGood = original;
    if (mine !== token || disposed || !lastGood) return;
    if (held) show('held', HELD);
    else show('ok', DOUBTED);
  };

  /**
   * Looks at the fresh marks of other tabs again. A tab that is well renews its mark within a
   * second, or takes it away when it is closed or hidden: then the edit may run here too. A mark
   * that grows old instead was left by a tab that hung a moment ago.
   */
  const watch = () => {
    const now = new Map(marksOf(storageKey, ownMark).map((entry) => [entry.name, entry.time]));
    doubted = doubted.filter((entry) => now.get(entry.name) === entry.time);
    const gone = doubted.filter((entry) => isStale(entry.time));
    if (gone.length) {
      held = true;
      dead = gone.map((entry) => entry.name);
      doubted = [];
      setOpen(true);
      // Not while the original is still starting: `hold` says it then.
      if (lastGood && status.dataset.state === 'ok') show('held', HELD);
    } else if (doubted.length) watching = setTimeout(watch, 250);
    else runNow();
  };

  // ---- the editor

  let timer = 0;
  const paint = () => {
    // The extra line keeps the copy as tall as the textarea when the text ends in a newline.
    pre.innerHTML = `${highlight(textarea.value, known)}\n`;
    pre.scrollTop = textarea.scrollTop;
    pre.scrollLeft = textarea.scrollLeft;
    const edited = textarea.value !== original;
    resetButton.disabled = !edited;
    toggle.toggleAttribute('data-edited', edited);
  };
  const changed = () => {
    note = null;
    paint();
    remember(storageKey, original, textarea.value);
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };
  const runNow = () => {
    clearTimeout(timer);
    return run();
  };
  /** The same, asked for by the visitor: what was said about the saved edit has been read. */
  const runAsked = () => {
    note = null;
    return runNow();
  };

  // execCommand keeps the browser's own undo history, which assigning to `value` would wipe.
  const insert = (text) => {
    if (!document.execCommand?.('insertText', false, text)) {
      textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end');
      changed();
    }
  };

  const indentSelection = (outdent) => {
    const { value, selectionStart, selectionEnd } = textarea;
    const from = value.lastIndexOf('\n', selectionStart - 1) + 1;
    const lines = value.slice(from, selectionEnd).split('\n');
    const next = lines.map((line) => (outdent ? line.replace(/^ {1,2}/, '') : `  ${line}`));
    textarea.setSelectionRange(from, selectionEnd);
    insert(next.join('\n'));
    const firstShift = next[0].length - lines[0].length;
    const total = next.join('\n').length - lines.join('\n').length;
    textarea.setSelectionRange(Math.max(from, selectionStart + firstShift), selectionEnd + total);
  };

  textarea.addEventListener('input', changed);
  textarea.addEventListener('scroll', () => {
    pre.scrollTop = textarea.scrollTop;
    pre.scrollLeft = textarea.scrollLeft;
  });
  textarea.addEventListener('keydown', (event) => {
    const key = event.key ?? '';
    const command = event.ctrlKey || event.metaKey;
    if (command && (key === 'Enter' || key.toLowerCase() === 's')) {
      event.preventDefault();
      runAsked();
    } else if (key === 'Escape') {
      // Tab is taken for indenting, so Escape is the way out for keyboard users.
      event.preventDefault();
      event.stopPropagation();
      closeButton.focus();
    } else if (key === 'Tab' && !event.altKey && !command) {
      event.preventDefault();
      if (event.shiftKey || textarea.selectionStart !== textarea.selectionEnd) indentSelection(event.shiftKey);
      else insert('  ');
    } else if (key === 'Enter' && !event.shiftKey && !event.altKey && !event.isComposing) {
      // Keep the indentation of the line, one level deeper after an opening bracket.
      const before = textarea.value.slice(0, textarea.selectionStart);
      const line = before.slice(before.lastIndexOf('\n') + 1);
      const indent = line.match(/^ */)[0] + (/[{([]\s*$/.test(line) ? '  ' : '');
      event.preventDefault();
      insert(`\n${indent}`);
    }
    // Keys typed into the editor are not shortcuts of the page around it (space, arrows...).
    if (key !== 'Escape') event.stopPropagation();
  });
  for (const type of ['keyup', 'keypress']) textarea.addEventListener(type, (event) => event.stopPropagation());

  const setOpen = (open) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) paint();
  };
  toggle.addEventListener('click', () => {
    setOpen(panel.hidden);
    if (!panel.hidden && !touchFirst()) textarea.focus({ preventScroll: true });
  });
  runButton.addEventListener('click', runAsked);
  closeButton.addEventListener('click', () => {
    setOpen(false);
    toggle.focus();
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && event.target !== textarea) {
      setOpen(false);
      toggle.focus();
    }
  });
  // What Reset and the presets do. The focus stays on the button that was pressed: the visitor
  // wants to see what the code does, not to type, and Tab would not get them out of the editor.
  const replaceAll = (code, pressed) => {
    if (touchFirst()) {
      // Not even for a moment may the editor have the focus here: the keyboard would come up. So
      // this cannot go through execCommand, which types into what has the focus, and Ctrl+Z
      // does not bring back what was there.
      textarea.value = code;
      changed();
    } else {
      // Goes through the editor's own editing, so that Ctrl+Z brings back what was there.
      textarea.focus({ preventScroll: true });
      textarea.select();
      insert(code);
      textarea.setSelectionRange(0, 0);
    }
    // Reset has just switched itself off, and a disabled button cannot keep the focus: it would
    // fall to the page, and the next Tab would start at the top. The button next to it takes it.
    const next = pressed.disabled ? copyButton : pressed;
    next.focus({ preventScroll: true });
    textarea.scrollTop = 0;
    return runAsked();
  };
  resetButton.addEventListener('click', () => replaceAll(original, resetButton));
  presets.forEach((preset, index) => {
    const button = presetButtons[index];
    button.addEventListener('click', () => replaceAll(preset.code.replace(/\r\n/g, '\n').trim() + '\n', button));
  });
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textarea.value);
      copyButton.textContent = 'Copied';
    } catch {
      copyButton.textContent = 'Select and copy';
    }
    setTimeout(() => (copyButton.textContent = 'Copy'), 1600);
  });

  const saved = savedEdit(storageKey, original);
  const others = marksOf(storageKey, ownMark);
  if (saved === null) {
    // Nothing is saved that a mark could speak against. Those that nobody renews any more are cleared away.
    for (const entry of others) if (isStale(entry.time)) mark(entry.name, false);
  } else {
    // An old mark: the tab that left it hung, or the browser went down with it.
    dead = others.filter((entry) => isStale(entry.time)).map((entry) => entry.name);
    held = dead.length > 0;
    // Fresh ones only: a second window that is well, or a tab that hung a moment ago. `watch` finds out which.
    if (!held) doubted = others;
  }
  const waiting = () => held || doubted.length > 0;
  textarea.value = saved ?? original;
  lastGood = '';
  // Open when an edit is held back: the reason is in the panel, and so is the button to run it.
  setOpen(options.open === true || held);
  paint();
  if (doubted.length) watching = setTimeout(watch, 250);
  const say = (state, text) => {
    note = { state, text };
    show(state, text);
  };
  const ready = (waiting() ? hold() : run()).then(() => {
    // Saved edits that no longer start are not worth keeping the page broken for.
    if (!lastGood && textarea.value !== original && !disposed) {
      const message = status.textContent;
      textarea.value = original;
      paint();
      remember(storageKey, original, original);
      return run().then(() => say('error', `Your saved edit was dropped. ${message}`));
    }
    if (lastGood === original && dropped.has(storageKey) && !disposed) say('ok', DROPPED);
  });

  return {
    /** The panel's root element. */
    element: panel,
    /** The button that opens it; move it into your own toolbar if you like. */
    toggle,
    /** Resolves once the first run has started (or failed to). */
    ready,
    /** The text in the editor, and the text that is running (they differ while there is an error). */
    get code() {
      return textarea.value;
    },
    get applied() {
      return applied;
    },
    /** Replaces the text and runs it, as if the visitor had typed it. */
    setCode(code) {
      textarea.value = code;
      paint();
      remember(storageKey, original, code);
      return runAsked();
    },
    /**
     * Runs the code again, for a page whose scene has changed under it. That is the page asking and
     * not the visitor: an edit that is held back stays held back, and the original starts over.
     * What the panel had to say about a saved edit that it dropped is still to be read afterwards.
     */
    async run() {
      const said = note;
      await (waiting() ? hold() : runNow());
      if (said && said === note && !disposed && status.dataset.state === 'ok') show(said.state, said.text);
    },
    open: () => setOpen(true),
    close: () => setOpen(false),
    /** Stops the code and removes the panel. */
    dispose() {
      disposed = true;
      token++;
      clearTimeout(timer);
      clearTimeout(watching);
      clearInterval(beat);
      stop();
      document.removeEventListener('visibilitychange', guard);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      // A panel that is taken away has ended well: its own mark goes with it. The marks that hold
      // an edit back are other tabs' and stay, for the panel that comes after this one.
      mark(ownMark, false);
      toggle.remove();
      panel.remove();
    },
  };
}

const PLAYER_ABOUT = 'the MidiPlayer: on(), onFrame(), onBeat(), envelope(), upcoming(), audio, time...';
const SETTINGS = ['offset', 'loop', 'playbackRate', 'maxCatchUp'];

/**
 * The usual wiring of a panel: the code gets `player` and whatever the stage hands out, and
 * each run is undone before the next. `player` is a scope of the real player (`player.scope()`),
 * so everything the code subscribes to goes with the run, errors in its callbacks are shown in
 * the panel, and player settings the code changed (loop, loop region, offset, rate) are put back.
 *
 * @param {object} player A MidiPlayer.
 * @param {object} stage
 * @param {{ name: string, about: string }[]} stage.names What the code can use besides `player`.
 * @param {() => Record<string, unknown>} stage.values Those things, by name. Called for every run.
 * @param {() => void} [stage.reset] Puts the scene back to rest. Called before and after every run.
 * @param {object} options The options of `createLiveCode`, without `names` and `start`.
 */
export function attachLiveCode(player, stage, options) {
  return createLiveCode({
    ...options,
    names: [{ name: 'player', about: PLAYER_ABOUT }, ...stage.names],
    start: ({ report }) => {
      stage.reset?.();
      const scope = player.scope({ onError: report });
      const changed = new Map(); // setting -> its value before the code touched it
      let region; // the loop region before the code touched it
      const keepRegion = () => {
        const state = player.getState();
        region ??= [state.loopStart ?? null, state.loopEnd ?? null];
      };
      const view = new Proxy(scope, {
        get(target, key) {
          if (key === 'setLoopRegion' || key === 'clearLoopRegion') {
            return (...values) => {
              keepRegion();
              return target[key](...values);
            };
          }
          return target[key];
        },
        set(target, key, value) {
          if (SETTINGS.includes(key) && !changed.has(key)) changed.set(key, player[key]);
          target[key] = value;
          return true;
        },
      });
      return {
        values: { ...stage.values(), player: view },
        dispose: () => {
          scope.dispose();
          for (const [key, value] of changed) player[key] = value;
          if (region) {
            if (region[0] === null || region[1] === null) player.clearLoopRegion();
            else player.setLoopRegion(region[0], region[1]);
          }
          stage.reset?.();
        },
      };
    },
  });
}
