import { sendDebug } from './api.js';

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
  Vim.defineEx('nohlsearch', 'noh', () => {
    // Clearing active selection/search highlight cleanly
    const el = document.querySelector('.cm-editor');
    el?.querySelectorAll('.cm-searchMatch').forEach((node) => {
      node.classList.remove('cm-searchMatch', 'cm-searchMatch-selected');
    });
    vimCallbacks.onCommand('noh');
  });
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

export function createEditor({
  container,
  initialDoc,
  initialVim = false,
  debug = false,
  onDocChange,
  onSelectionChange,
  onVimModeChange,
  onSave,
  onQuit,
  onSaveAndQuit,
  onCommand,
}) {
  if (onSave) vimCallbacks.onSave = onSave;
  if (onQuit) vimCallbacks.onQuit = onQuit;
  if (onSaveAndQuit) vimCallbacks.onSaveAndQuit = onSaveAndQuit;
  if (onCommand) vimCallbacks.onCommand = onCommand;
  ensureExCommands();

  const vimCompartment = new Compartment();
  let vimListenerBound = false;

  const smartPaste = EditorView.domEventHandlers({
    paste(event, view) {
      const sel = view.state.selection.main;
      if (sel.empty) return false;
      const pasted = event.clipboardData?.getData('text/plain')?.trim();
      if (!pasted || !/^https?:\/\/\S+$/i.test(pasted)) return false;
      event.preventDefault();
      const selected = view.state.sliceDoc(sel.from, sel.to);
      const insert = `[${selected}](${pasted})`;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: { anchor: sel.from + insert.length },
      });
      return true;
    },
  });

  const dbg = (event, data) => {
    if (debug) sendDebug(event, data);
  };

  const vimExtensionSet = [
    vim({ status: true }),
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

  const state = EditorState.create({
    doc: initialDoc,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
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
          onSelectionChange?.(update.state);
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent: container });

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
