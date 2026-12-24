import { sendDebug, uploadImage } from './api.js';

const {
  EditorState,
  Compartment,
  Prec,
  StateField,
  StateEffect,
  EditorView,
  Decoration,
  gutter,
  GutterMarker,
  highlightActiveLineGutter,
  keymap,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  markdown,
  markdownLanguage,
  searchKeymap,
  highlightSelectionMatches,
  vim,
  Vim,
  getCM,
} = window.CM;

const setYankFlash = StateEffect.define();

const yankFlashField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    decos = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setYankFlash)) {
        if (!e.value) return Decoration.none;
        const { from, to } = e.value;
        if (from < to) {
          return Decoration.set([
            Decoration.mark({ class: 'cm-yank-flash' }).range(from, to),
          ]);
        }
        return Decoration.none;
      }
    }
    return decos;
  },
  provide(field) {
    return EditorView.decorations.from(field);
  },
});

class RelLineMarker extends GutterMarker {
  constructor(text, isCurrent) {
    super();
    this.text = text;
    this.isCurrent = isCurrent;
  }
  eq(other) {
    return other.text === this.text && other.isCurrent === this.isCurrent;
  }
  toDOM() {
    const span = document.createElement('span');
    span.textContent = this.text;
    span.className = this.isCurrent ? 'rel-ln is-current' : 'rel-ln';
    return span;
  }
}

const relativeLineNumbers = [
  highlightActiveLineGutter(),
  gutter({
    class: 'cm-lineNumbers',
    lineMarker(view, line) {
      const state = view.state;
      const curLine = state.doc.lineAt(state.selection.main.head).number;
      const lineNo = state.doc.lineAt(line.from).number;
      if (lineNo === curLine) {
        return new RelLineMarker(String(lineNo), true);
      }
      return new RelLineMarker(String(Math.abs(lineNo - curLine)), false);
    },
    lineMarkerChange(update) {
      if (update.docChanged) return true;
      if (!update.selectionSet) return false;
      const oldLine = update.startState.doc.lineAt(update.startState.selection.main.head).number;
      const newLine = update.state.doc.lineAt(update.state.selection.main.head).number;
      return oldLine !== newLine;
    },
    initialSpacer(view) {
      return new RelLineMarker(String(Math.max(10, view.state.doc.lines)), false);
    },
  }),
];

let exRegistered = false;
const vimCallbacks = {
  onSave: () => {},
  onQuit: () => {},
  onSaveAndQuit: () => {},
  onCommand: () => {},
};

function ensureExCommands() {
  if (exRegistered || !Vim) return;
  exRegistered = true;

  // Non-recursive wrapped-line movement for long CJK Markdown paragraphs
  Vim.noremap('j', 'gj', 'normal');
  Vim.noremap('k', 'gk', 'normal');
  Vim.noremap('j', 'gj', 'visual');
  Vim.noremap('k', 'gk', 'visual');

  Vim.defineEx('write', 'w', () => vimCallbacks.onSave());
  Vim.defineEx('quit', 'q', (_cm, params) => vimCallbacks.onQuit(Boolean(params?.bang)));
  Vim.defineEx('wq', 'wq', () => vimCallbacks.onSaveAndQuit());

  // Editor-integrated Ex commands (prefix MUST be a true prefix of name in codemirror-vim)
  const argOf = (params) => (params?.args && params.args[0] ? String(params.args[0]).toLowerCase() : '');
  Vim.defineEx('read', 're', () => vimCallbacks.onCommand('read'));
  Vim.defineEx('preview', 'prev', () => vimCallbacks.onCommand('read'));
  Vim.defineEx('edit', 'ed', () => vimCallbacks.onCommand('edit'));
  Vim.defineEx('theme', 'th', (_cm, params) => vimCallbacks.onCommand('theme', argOf(params)));
  Vim.defineEx('font', 'fo', (_cm, params) => vimCallbacks.onCommand('font', argOf(params)));
  Vim.defineEx('focus', 'foc', () => vimCallbacks.onCommand('focus'));
  Vim.defineEx('export', 'exp', () => vimCallbacks.onCommand('export'));
  // Vim.defineEx('print', 'pr', () => vimCallbacks.onCommand('print'));
  Vim.defineEx('copy', 'cop', () => vimCallbacks.onCommand('copy'));
  Vim.defineEx('palette', 'pal', () => vimCallbacks.onCommand('palette'));
  Vim.defineEx('find', 'fi', () => vimCallbacks.onCommand('find'));
  Vim.defineEx('ls', 'ls', () => vimCallbacks.onCommand('buffers'));
  Vim.defineEx('buffers', 'buf', () => vimCallbacks.onCommand('buffers'));
  Vim.defineEx('bnext', 'bn', () => vimCallbacks.onCommand('bnext'));
  Vim.defineEx('bprev', 'bp', () => vimCallbacks.onCommand('bprev'));
  Vim.defineEx('bdelete', 'bd', (_cm, params) => vimCallbacks.onCommand('bdelete', params?.bang ? '!' : ''));
  Vim.defineEx('new', 'new', () => vimCallbacks.onCommand('new'));
  Vim.defineEx('nohlsearch', 'noh', () => {
    // Clearing active selection/search highlight cleanly
    const el = document.querySelector('.cm-editor');
    el?.querySelectorAll('.cm-searchMatch').forEach((node) => {
      node.classList.remove('cm-searchMatch', 'cm-searchMatch-selected');
    });
    vimCallbacks.onCommand('noh');
  });
}

const SLASH_COMMANDS = [
  {
    name: 'table',
    short: 'ta',
    desc: '3-col table',
    build: () => {
      const insert = '| Col 1 | Col 2 | Col 3 |\n| --- | --- | --- |\n|  |  |  |\n';
      return { insert, cursorOffset: 2, cursorEnd: 7 };
    },
  },
  {
    name: 'code',
    short: 'co',
    desc: 'Code block',
    build: () => ({ insert: '```\n\n```', cursorOffset: 3 }),
  },
  {
    name: 'details',
    short: 'de',
    desc: 'Collapsible block',
    build: () => ({
      insert: '<details>\n<summary>Title</summary>\n\n\n</details>',
      cursorOffset: 19,
      cursorEnd: 24,
    }),
  },
  {
    name: 'todo',
    short: 'td',
    desc: 'Task item',
    build: () => ({ insert: '- [ ] ', cursorOffset: 6 }),
  },
  {
    name: 'h1',
    short: '',
    desc: 'Heading 1',
    build: () => ({ insert: '# ', cursorOffset: 2 }),
  },
  {
    name: 'h2',
    short: '',
    desc: 'Heading 2',
    build: () => ({ insert: '## ', cursorOffset: 3 }),
  },
  {
    name: 'h3',
    short: '',
    desc: 'Heading 3',
    build: () => ({ insert: '### ', cursorOffset: 4 }),
  },
  {
    name: 'quote',
    short: 'qt',
    desc: 'Blockquote',
    build: () => ({ insert: '> ', cursorOffset: 2 }),
  },
  {
    name: 'hr',
    short: 'div',
    desc: 'Divider',
    build: () => ({ insert: '---\n', cursorOffset: 4 }),
  },
  {
    name: 'link',
    short: 'lk',
    desc: 'Link',
    build: () => ({ insert: '[](https://)', cursorOffset: 1 }),
  },
  {
    name: 'img',
    short: 'im',
    desc: 'Image',
    build: () => ({ insert: '![]()', cursorOffset: 2 }),
  },
  {
    name: 'date',
    short: 'da',
    desc: 'Today (YYYY-MM-DD)',
    build: () => {
      const d = new Date();
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return { insert: iso, cursorOffset: iso.length };
    },
  },
  {
    name: 'datetime',
    short: 'dt',
    desc: 'Now (YYYY-MM-DD HH:MM)',
    build: () => {
      const d = new Date();
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return { insert: iso, cursorOffset: iso.length };
    },
  },
  {
    name: 'draw',
    short: 'dr',
    desc: 'Sketchpad canvas',
    action: 'draw',
  },
];

function createSlashMenu(getView, isEnabled, onAction) {
  const menuEl = document.getElementById('slash-menu');
  let active = false;
  let range = null; // { from, to }
  let matches = [];
  let selected = 0;

  function close() {
    active = false;
    range = null;
    matches = [];
    selected = 0;
    if (menuEl) menuEl.hidden = true;
  }

  function applyCommand(cmd) {
    const view = getView();
    if (!view || !range || !cmd) return;
    const { from, to } = range;
    if (cmd.action) {
      close();
      view.dispatch({
        changes: { from, to, insert: '' },
        selection: { anchor: from },
      });
      onAction?.(cmd.action);
      return;
    }
    const { insert, cursorOffset, cursorEnd } = cmd.build();
    close();
    view.dispatch({
      changes: { from, to, insert },
      selection: {
        anchor: from + cursorOffset,
        head: from + (cursorEnd ?? cursorOffset),
      },
      scrollIntoView: true,
    });
    view.focus();
  }

  function render(view) {
    if (!menuEl || !matches.length || !range) {
      close();
      return;
    }
    menuEl.innerHTML = '';
    matches.forEach((cmd, idx) => {
      const li = document.createElement('li');
      li.className = `slash-item${idx === selected ? ' is-selected' : ''}`;
      li.setAttribute('role', 'option');

      const nameEl = document.createElement('span');
      nameEl.textContent = `/${cmd.name}`;
      const descEl = document.createElement('span');
      descEl.className = 'slash-desc';
      descEl.textContent = cmd.desc;

      li.appendChild(nameEl);
      li.appendChild(descEl);
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyCommand(cmd);
      });
      menuEl.appendChild(li);
    });

    const coords = view.coordsAtPos(range.from);
    if (coords) {
      const menuHeight = Math.min(280, matches.length * 32 + 12);
      const top =
        coords.bottom + menuHeight + 12 > window.innerHeight
          ? Math.max(12, coords.top - menuHeight - 6)
          : coords.bottom + 6;
      const left = Math.min(Math.max(12, coords.left), window.innerWidth - 264);
      menuEl.style.top = `${top}px`;
      menuEl.style.left = `${left}px`;
    }
    menuEl.hidden = false;
    const activeItem = menuEl.children[selected];
    activeItem?.scrollIntoView({ block: 'nearest' });
  }

  function update(view) {
    if (!menuEl || !isEnabled()) {
      close();
      return;
    }
    if (view.composing) {
      close();
      return;
    }
    const sel = view.state.selection.main;
    if (!sel.empty) {
      close();
      return;
    }
    // In Vim mode, only trigger Slash Commands inside INSERT mode (keep Normal '/' search intact)
    const cm = getCM?.(view);
    const vimState = cm?.state?.vim;
    if (vimState && !vimState.insertMode) {
      close();
      return;
    }

    const line = view.state.doc.lineAt(sel.head);
    const before = line.text.slice(0, sel.head - line.from);
    const m = /(?:^|\s)\/([a-z0-9]*)$/i.exec(before);
    if (!m) {
      close();
      return;
    }

    const query = m[1].toLowerCase();
    const filtered = SLASH_COMMANDS.filter(
      (c) => !query || c.name.startsWith(query) || (c.short && c.short.startsWith(query))
    );
    if (!filtered.length) {
      close();
      return;
    }

    range = { from: sel.head - query.length - 1, to: sel.head };
    matches = filtered;
    if (selected >= matches.length) selected = 0;
    if (!active) selected = 0;
    active = true;
    render(view);
  }

  function handleKey(key) {
    if (!active || !matches.length) return false;
    const view = getView();
    if (!view) return false;
    if (key === 'ArrowDown' || key === 'Tab') {
      selected = (selected + 1) % matches.length;
      render(view);
      return true;
    }
    if (key === 'ArrowUp' || key === 'Shift-Tab') {
      selected = (selected - 1 + matches.length) % matches.length;
      render(view);
      return true;
    }
    if (key === 'Enter') {
      applyCommand(matches[selected]);
      return true;
    }
    if (key === 'Escape') {
      close();
      return true;
    }
    return false;
  }

  return { update, close, handleKey, isOpen: () => active };
}

function smartListEnter(view) {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  const text = line.text;

  // Empty list item / task / quote -> exit cleanly
  const emptyList = /^(\s*)(?:[-*+]|\d+[.)]|>)(?:\s\[[ xX]\])?\s*$/.exec(text);
  if (emptyList && sel.head === line.to) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
    });
    return true;
  }

  // Task list continuation
  const taskMatch = /^(\s*)([-*+])\s\[[ xX]\]\s+/.exec(text);
  if (taskMatch && sel.head >= line.from + taskMatch[0].length) {
    const insert = `\n${taskMatch[1]}${taskMatch[2]} [ ] `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
    });
    return true;
  }

  // Unordered list continuation
  const ulMatch = /^(\s*)([-*+])\s+/.exec(text);
  if (ulMatch && sel.head >= line.from + ulMatch[0].length) {
    const insert = `\n${ulMatch[1]}${ulMatch[2]} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
    });
    return true;
  }

  // Ordered list continuation
  const olMatch = /^(\s*)(\d+)([.)])\s+/.exec(text);
  if (olMatch && sel.head >= line.from + olMatch[0].length) {
    const nextNum = Number(olMatch[2]) + 1;
    const insert = `\n${olMatch[1]}${nextNum}${olMatch[3]} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
    });
    return true;
  }

  // Blockquote continuation
  const bqMatch = /^(\s*>\s?)/.exec(text);
  if (bqMatch && sel.head >= line.from + bqMatch[0].length) {
    const insert = `\n${bqMatch[1]}`;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
    });
    return true;
  }

  return false;
}

function copyToSystemClipboard(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {
    // ignore
  }
  ta.remove();
}

export function createEditor({
  container,
  initialDoc,
  initialVim = false,
  slash = true,
  debug = false,
  onDocChange,
  onSelectionChange,
  onVimModeChange,
  onSave,
  onQuit,
  onSaveAndQuit,
  onCommand,
  onNotify,
  onOpenDraw,
}) {
  if (onSave) vimCallbacks.onSave = onSave;
  if (onQuit) vimCallbacks.onQuit = onQuit;
  if (onSaveAndQuit) vimCallbacks.onSaveAndQuit = onSaveAndQuit;
  if (onCommand) vimCallbacks.onCommand = onCommand;
  ensureExCommands();

  const vimCompartment = new Compartment();
  let vimListenerBound = false;

  const insertImageFile = async (v, file, atPos) => {
    try {
      const relPath = await uploadImage(file);
      const rawName = (file.name || '').replace(/\.[^.]+$/, '').trim();
      const alt = rawName && rawName.toLowerCase() !== 'image' ? rawName : 'image';
      const md = `![${alt}](${relPath})`;
      const sel = v.state.selection.main;
      const from = atPos ?? sel.from;
      const to = atPos ?? sel.to;
      v.dispatch({
        changes: { from, to, insert: md },
        selection: { anchor: from + md.length },
        scrollIntoView: true,
      });
      onNotify?.('Image inserted');
    } catch (err) {
      onNotify?.(err.message || 'Image paste failed');
    }
  };

  const smartPaste = EditorView.domEventHandlers({
    paste(event, v) {
      // 1. Check clipboard for image data (screenshots / copied images)
      const items = event.clipboardData?.items;
      if (items) {
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              event.preventDefault();
              insertImageFile(v, file);
              return true;
            }
          }
        }
      }

      // 2. Wrap selected text with pasted URL -> [text](url)
      const sel = v.state.selection.main;
      if (sel.empty) return false;
      const pasted = event.clipboardData?.getData('text/plain')?.trim();
      if (!pasted || !/^https?:\/\/\S+$/i.test(pasted)) return false;
      event.preventDefault();
      const selected = v.state.sliceDoc(sel.from, sel.to);
      const insert = `[${selected}](${pasted})`;
      v.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: { anchor: sel.from + insert.length },
      });
      return true;
    },
    drop(event, v) {
      const files = event.dataTransfer?.files;
      if (!files || !files.length) return false;
      const imgFile = Array.from(files).find((f) => f.type && f.type.startsWith('image/'));
      if (!imgFile) return false;
      event.preventDefault();
      const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
      insertImageFile(v, imgFile, pos ?? undefined);
      return true;
    },
  });

  const dbg = (event, data) => {
    if (debug) sendDebug(event, data);
  };

  const halfPageScroll = (dir) => (v) => {
    const cm = getCM?.(v);
    const vimState = cm?.state?.vim;
    // Only take over Ctrl-d / Ctrl-u in Vim Normal / Visual mode
    if (!vimState || vimState.insertMode) return false;
    const pane = document.getElementById('pane-editor');
    const step = Math.max(160, (pane ? pane.clientHeight : window.innerHeight) * 0.5);
    const head = v.state.selection.main.head;
    const coords = v.coordsAtPos(head);
    const rect = (pane || document.documentElement).getBoundingClientRect();
    let targetPos = head;
    if (coords) {
      const targetY = coords.top + dir * step;
      const found = v.posAtCoords({ x: coords.left, y: Math.max(rect.top + 8, Math.min(v.contentDOM.getBoundingClientRect().bottom - 4, targetY)) });
      if (found != null) {
        targetPos = found;
      } else {
        const curLine = v.state.doc.lineAt(head).number;
        const linesPerHalf = Math.max(5, Math.round(step / 24));
        const nextLine = Math.max(1, Math.min(v.state.doc.lines, curLine + dir * linesPerHalf));
        targetPos = v.state.doc.line(nextLine).from;
      }
    }
    if (pane) {
      pane.scrollTop += dir * step;
    }
    if (vimState.visualMode) {
      v.dispatch({
        selection: { anchor: v.state.selection.main.anchor, head: targetPos },
      });
    } else {
      v.dispatch({ selection: { anchor: targetPos } });
    }
    return true;
  };

  const vimExtensionSet = [
    vim({ status: true }),
    Prec.highest(
      keymap.of([
        { key: 'Ctrl-d', run: halfPageScroll(1) },
        { key: 'Ctrl-u', run: halfPageScroll(-1) },
      ])
    ),
    // Prevent leaked IME / empty inputHandler events in Normal/Visual mode from wiping selected text
    Prec.low(
      EditorView.inputHandler.of((v, from, to, text) => {
        const cm = getCM?.(v);
        const vimState = cm?.state?.vim;
        dbg('inputHandler.low', {
          from,
          to,
          text,
          insertMode: vimState?.insertMode,
          visualMode: vimState?.visualMode,
          isVimOp: cm?.curOp?.isVimOp,
          composing: v.composing,
        });
        if (
          vimState &&
          !vimState.insertMode &&
          !cm?.curOp?.isVimOp &&
          !vimState.expectLiteralNext
        ) {
          if (text === '' || from !== to || text.length > 0) {
            dbg('inputHandler.blocked', { from, to, text });
            return true;
          }
        }
        return false;
      })
    ),
    relativeLineNumbers,
  ];

  let view = null;
  const slashMenu = createSlashMenu(() => view, () => slash, (action) => {
    if (action === 'draw') onOpenDraw?.();
  });

  const slashKeymap = Prec.highest(
    keymap.of([
      { key: 'ArrowDown', run: () => slashMenu.handleKey('ArrowDown') },
      { key: 'ArrowUp', run: () => slashMenu.handleKey('ArrowUp') },
      { key: 'Tab', run: () => slashMenu.handleKey('Tab') },
      { key: 'Shift-Tab', run: () => slashMenu.handleKey('Shift-Tab') },
      { key: 'Enter', run: () => slashMenu.handleKey('Enter') },
      { key: 'Escape', run: () => slashMenu.handleKey('Escape') },
    ])
  );

  const state = EditorState.create({
    doc: initialDoc,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      slashKeymap,
      vimCompartment.of(initialVim ? vimExtensionSet : []),
      yankFlashField,
      history(),
      drawSelection(),
      dropCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorView.scrollMargins.of(() => ({ top: 100, bottom: 100 })),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage }),
      smartPaste,
      keymap.of([
        { key: 'Enter', run: smartListEnter },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          docChangedSinceKey = true;
          if (debug) {
            const changes = [];
            update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
              changes.push({
                fromA,
                toA,
                delLen: toA - fromA,
                ins: inserted.toString().slice(0, 40),
              });
            });
            const cm = getCM?.(update.view);
            const vs = cm?.state?.vim;
            const txs = update.transactions.map((t) => ({
              userEvent: t.annotation(EditorState.allowMultipleSelections) ? undefined : undefined,
              isUser: t.isUserEvent('input') ? 'input' : t.isUserEvent('delete') ? 'delete' : t.isUserEvent('undo') ? 'undo' : 'other',
            }));
            dbg('docChanged', {
              changes,
              oldLen: update.startState.doc.length,
              newLen: update.state.doc.length,
              mode: vs?.insertMode ? 'insert' : vs?.visualMode ? (vs.visualLine ? 'visual-line' : 'visual') : 'normal',
              txs,
              stack: new Error().stack?.split('\n').slice(1, 5).map((s) => s.trim()),
            });
          }
          onDocChange?.(update.state.doc.toString());
        }
        if (update.selectionSet || update.docChanged) {
          slashMenu.update(update.view);
          onSelectionChange?.(update.state);
        }
        if (update.focusChanged && !update.view.hasFocus) {
          slashMenu.close();
        }
      }),
    ],
  });

  view = new EditorView({ state, parent: container });

  if (debug) {
    view.contentDOM.addEventListener('keydown', (e) => {
      const cm = getCM?.(view);
      const vs = cm?.state?.vim;
      dbg('keydown', {
        key: e.key,
        code: e.code,
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        composing: e.isComposing,
        mode: vs?.insertMode ? 'insert' : vs?.visualMode ? (vs.visualLine ? 'visual-line' : 'visual') : 'normal',
        sel: { from: view.state.selection.main.from, to: view.state.selection.main.to },
      });
    }, true);
    view.contentDOM.addEventListener('compositionstart', (e) => {
      dbg('compositionstart', { data: e.data });
    }, true);
    view.contentDOM.addEventListener('compositionend', (e) => {
      dbg('compositionend', { data: e.data });
    }, true);
    dbg('init', { vim: initialVim, docLen: initialDoc.length });
  }

  let yankTimer = null;
  let pendingYank = false;
  let docChangedSinceKey = false;
  let lastVisualRange = null;

  function flashRange(from, to) {
    if (from == null || to == null || from >= to) return;
    const max = view.state.doc.length;
    const s = Math.max(0, Math.min(from, max));
    const e = Math.max(0, Math.min(to, max));
    if (s >= e) return;
    view.dispatch({ effects: setYankFlash.of({ from: s, to: e }) });
    clearTimeout(yankTimer);
    yankTimer = setTimeout(() => {
      view.dispatch({ effects: setYankFlash.of(null) });
    }, 180);
  }

  function bindVimModeListener() {
    if (vimListenerBound) return;
    const cm = getCM?.(view);
    if (!cm) return;
    vimListenerBound = true;
    cm.on('vim-mode-change', (e) => {
      dbg('vim-mode-change', e);
      onVimModeChange?.(e?.mode || 'normal');
    });
    cm.on('vim-keypress', (key) => {
      dbg('vim-keypress', { key, sel: view.state.selection.main });
      const sel = view.state.selection.main;
      if (!sel.empty) {
        lastVisualRange = { from: sel.from, to: sel.to };
      }
      if (key === 'y' || key === 'Y') {
        pendingYank = true;
        docChangedSinceKey = false;
      }
    });
    cm.on('vim-command-done', () => {
      if (pendingYank && !docChangedSinceKey) {
        const reg = Vim.getRegisterController?.().unnamedRegister;
        const yankedText = reg?.toString?.() || '';
        if (yankedText) {
          copyToSystemClipboard(yankedText);
        }
        const head = view.state.selection.main.head;
        if (reg?.linewise) {
          const line = view.state.doc.lineAt(head);
          const count = Math.max(1, yankedText.replace(/\n$/, '').split('\n').length);
          const endLineNo = Math.min(view.state.doc.lines, line.number + count - 1);
          const endLine = view.state.doc.line(endLineNo);
          flashRange(line.from, endLine.to);
        } else if (lastVisualRange) {
          flashRange(lastVisualRange.from, lastVisualRange.to);
        } else if (yankedText) {
          const docStr = view.state.doc.toString();
          const idx = docStr.indexOf(yankedText, Math.max(0, head - yankedText.length));
          if (idx !== -1) {
            flashRange(idx, idx + yankedText.length);
          }
        }
      }
      pendingYank = false;
      docChangedSinceKey = false;
      lastVisualRange = null;
    });
  }

  if (initialVim) {
    bindVimModeListener();
    onVimModeChange?.('normal');
  }

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue: (text) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    },
    setVimMode: (enabled) => {
      vimListenerBound = false;
      view.dispatch({
        effects: vimCompartment.reconfigure(enabled ? vimExtensionSet : []),
      });
      if (enabled) {
        bindVimModeListener();
        onVimModeChange?.('normal');
      } else {
        onVimModeChange?.(null);
      }
      view.focus();
    },
    jumpTo: (pos) => {
      const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
      view.dispatch({
        selection: { anchor: clamped },
        scrollIntoView: true,
      });
      view.focus();
    },
  };
}
