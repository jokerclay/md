import { fetchConfig, fetchDoc, saveDoc, newDraftOnServer, openFileOnServer, assetUrl, sendPing, sendBye, quitServer, extractOutline, countText } from './api.js';
import { createEditor } from './editor.js';
import { renderReading, syncPreviewHighlight, exportStandaloneHtml } from './reader.js';
import { showToast, renderOutline, createCommandPalette, createFilePicker, createFuzzyFinder, attachExAutocomplete } from './ui.js';
import { createSketchpad } from './draw.js';

const PREF_KEY = 'md_edit_prefs_v1';

const state = {
  mode: 'edit', // 'edit' (split) | 'read' (centered)
  name: 'Untitled.md',
  path: '',
  hasPath: false,
  mtimeMs: null,
  savedContent: '',
  dirty: false,
  focusMode: false,
  vim: false,
  slash: true,
  debug: false,
  vimSubMode: 'normal',
  theme: 'auto', // 'auto' | 'light' | 'dark'
  font: 'sans', // 'sans' | 'serif'
  fontSize: 16,
  width: 720,
  scrolloff: 0.30,
  outline: [],
};

let editor = null;
let filePicker = null;
let fuzzyFinder = null;
let sketchpad = null;
let buffers = [];
let activeBufId = null;
let nextBufId = 1;
let typingTimer = null;
let renderTimer = null;
let syncLock = null;
let syncLockTimer = null;

function loadPrefs(serverCfg) {
  state.debug = Boolean(serverCfg && serverCfg.debug);
  if (serverCfg && serverCfg.hasFile) {
    // md.conf is the single source of truth when present
    if (serverCfg.theme) state.theme = serverCfg.theme;
    if (serverCfg.font) state.font = serverCfg.font;
    if (serverCfg.mode) state.mode = serverCfg.mode;
    if (typeof serverCfg.vim === 'boolean') state.vim = serverCfg.vim;
    if (typeof serverCfg.focus === 'boolean') state.focusMode = serverCfg.focus;
    if (typeof serverCfg.slash === 'boolean') state.slash = serverCfg.slash;
    if (typeof serverCfg.fontSize === 'number') state.fontSize = serverCfg.fontSize;
    if (typeof serverCfg.width === 'number') state.width = serverCfg.width;
    if (typeof serverCfg.scrolloff === 'number') state.scrolloff = serverCfg.scrolloff;
  } else {
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      if (raw.theme) state.theme = raw.theme;
      if (raw.font) state.font = raw.font;
      if (typeof raw.vim === 'boolean') state.vim = raw.vim;
    } catch {
      // ignore
    }
  }
  applyPrefs();
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREF_KEY,
      JSON.stringify({ theme: state.theme, font: state.font, vim: state.vim })
    );
  } catch {
    // ignore
  }
}

function applyPrefs() {
  const root = document.documentElement;
  if (state.theme === 'auto') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', state.theme);
  }
  root.style.setProperty('--text-size', `${state.fontSize}px`);
  root.style.setProperty('--measure', `${state.width}px`);
  document.body.setAttribute('data-mode', state.mode);
  document.body.setAttribute('data-font', state.font);
  document.body.classList.toggle('is-focus', state.focusMode);
  document.body.classList.toggle('is-vim', state.vim);
  updateVimBadge();
}

function updateVimBadge() {
  const badge = document.getElementById('vim-badge');
  if (!badge) return;
  if (!state.vim) {
    badge.hidden = true;
    return;
  }
  const map = { normal: 'N', insert: 'I', visual: 'V', replace: 'R' };
  const letter = map[state.vimSubMode] || 'N';
  badge.hidden = false;
  badge.textContent = letter;
  badge.setAttribute('data-vim-mode', state.vimSubMode || 'normal');
}

function draftKey() {
  return `md_draft:${state.path || 'untitled'}`;
}

function updateHud() {
  const fileNameEl = document.getElementById('file-name');
  fileNameEl.textContent = state.path || state.name;
  fileNameEl.title = state.path || state.name;
  document.title = `${state.dirty ? '• ' : ''}${state.name}`;
  document.getElementById('dirty-dot').hidden = !state.dirty;
  document.getElementById('mode-label').textContent = state.mode === 'read' ? 'Read' : 'Edit';

  if (editor) {
    const { words, chars } = countText(editor.getValue());
    document.getElementById('word-stat').textContent = `${words} words · ${chars} chars`;
  }
}

function updatePreviewSync(cmState) {
  if (state.mode !== 'edit' || !cmState) return;
  const readerHost = document.getElementById('reader-host');
  const previewPane = document.getElementById('pane-preview');
  const ranges = cmState.selection.ranges;
  let minFrom = ranges[0].from;
  let maxTo = ranges[0].to;
  let hasSelection = false;
  for (const r of ranges) {
    if (r.from < minFrom) minFrom = r.from;
    if (r.to > maxTo) maxTo = r.to;
    if (!r.empty) hasSelection = true;
  }
  const startLine = cmState.doc.lineAt(minFrom).number;
  const endLine = cmState.doc.lineAt(maxTo).number;
  // Guard against proportional scroll sync bouncing back to the left pane
  syncLock = 'left';
  clearTimeout(syncLockTimer);
  syncLockTimer = setTimeout(() => { syncLock = null; }, 80);
  syncPreviewHighlight(readerHost, startLine, endLine, hasSelection, previewPane);
}

function refreshPreview(immediate = false) {
  const readerHost = document.getElementById('reader-host');
  if (!editor || !readerHost) return;
  const run = () => {
    renderReading(readerHost, editor.getValue());
    if (state.mode === 'edit') {
      updatePreviewSync(editor.view.state);
    }
  };
  clearTimeout(renderTimer);
  if (immediate) {
    run();
  } else {
    renderTimer = setTimeout(run, 40);
  }
}

function updateOutline(cursorPos = 0) {
  if (!editor) return;
  const text = editor.getValue();
  state.outline = extractOutline(text);
  let activeIdx = 0;
  for (let i = 0; i < state.outline.length; i++) {
    if (state.outline[i].pos <= cursorPos) {
      activeIdx = i;
    }
  }
  renderOutline(state.outline, activeIdx, (item, idx) => {
    const target = document.getElementById(`md-h-${idx}`);
    if (state.mode === 'read') {
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      editor.jumpTo(item.pos);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function setMode(nextMode) {
  state.mode = nextMode;
  document.body.setAttribute('data-mode', nextMode);
  refreshPreview(true);
  if (nextMode === 'edit' && editor) {
    editor.view.focus();
  }
  updateHud();
}

function keepCursorComfortable() {
  if (state.mode !== 'edit' || !editor) return;
  const pane = document.getElementById('pane-editor');
  if (!pane) return;
  const head = editor.view.state.selection.main.head;
  const coords = editor.view.coordsAtPos(head);
  if (!coords) return;

  const rect = pane.getBoundingClientRect();
  // Generous scrolloff band: in Vim keep cursor near the visual middle band
  const marginRatio = state.vim ? state.scrolloff : Math.min(state.scrolloff, 0.16);
  const topBound = rect.top + Math.max(96, rect.height * marginRatio);
  const bottomBound = rect.bottom - Math.max(96, rect.height * marginRatio);

  if (coords.top < topBound) {
    pane.scrollTop += coords.top - topBound;
  } else if (coords.bottom > bottomBound) {
    pane.scrollTop += coords.bottom - bottomBound;
  }
}

function setupScrollSync() {
  const left = document.getElementById('pane-editor');
  const right = document.getElementById('pane-preview');
  if (!left || !right) return;

  const sync = (source, target, tag) => {
    if (state.mode !== 'edit') return;
    if (syncLock && syncLock !== tag) return;
    syncLock = tag;
    clearTimeout(syncLockTimer);
    syncLockTimer = setTimeout(() => { syncLock = null; }, 60);

    const maxSrc = source.scrollHeight - source.clientHeight;
    const maxDst = target.scrollHeight - target.clientHeight;
    if (maxSrc <= 0 || maxDst <= 0) return;
    target.scrollTop = (source.scrollTop / maxSrc) * maxDst;
  };

  left.addEventListener('scroll', () => sync(left, right, 'left'), { passive: true });
  right.addEventListener('scroll', () => sync(right, left, 'right'), { passive: true });
}

async function handleQuit(force = false) {
  saveActiveBufferSnapshot();
  const dirtyBuffers = buffers.filter((b) => b.dirty);
  if (dirtyBuffers.length && !force) {
    const names = dirtyBuffers.map((b) => b.name).join(', ');
    showToast(`Unsaved buffer(s): ${names} — use :w, :ls, or :q!`, 3200);
    return;
  }
  state.dirty = false;
  buffers.forEach((b) => { b.dirty = false; });
  showToast('Closed');
  await quitServer();
  window.close();
}

async function handleSaveAndQuit() {
  const saved = await handleSave();
  if (!saved) return;
  saveActiveBufferSnapshot();
  const otherDirty = buffers.filter((b) => b.dirty && b.id !== activeBufId);
  if (otherDirty.length) {
    const names = otherDirty.map((b) => b.name).join(', ');
    showToast(`Saved, but other unsaved buffer(s): ${names} (:ls or :q!)`, 3200);
    return;
  }
  await handleQuit(true);
}

async function handleSave({ force = false, saveAsOverride = '' } = {}) {
  if (!editor) return false;
  const content = editor.getValue();
  let saveAs = saveAsOverride;

  if (!state.hasPath && !saveAs) {
    const entered = window.prompt('Save file as:', state.name || 'note.md');
    if (!entered) return false;
    saveAs = entered.trim();
  }

  const res = await saveDoc({
    content,
    expectedMtimeMs: state.mtimeMs,
    force,
    saveAs,
  });

  if (res.ok && res.data.ok) {
    state.savedContent = content;
    state.dirty = false;
    state.mtimeMs = res.data.mtimeMs ?? state.mtimeMs;
    if (res.data.name) state.name = res.data.name;
    if (res.data.path) state.path = res.data.path;
    if (res.data.hasPath) state.hasPath = true;
    saveActiveBufferSnapshot();
    try {
      localStorage.removeItem(draftKey());
    } catch {
      // ignore
    }
    updateHud();
    showToast('Saved');
    return true;
  }

  if (res.status === 409 && res.data.exists) {
    const suggested = res.data.suggested || 'note-1.md';
    const overwrite = window.confirm(
      `"${saveAs}" already exists.\nOK to overwrite, or Cancel to save as "${suggested}".`
    );
    if (overwrite) {
      return handleSave({ force: true, saveAsOverride: saveAs });
    }
    const nextName = window.prompt('Save file as:', suggested);
    if (nextName && nextName.trim()) {
      return handleSave({ saveAsOverride: nextName.trim() });
    }
    return false;
  }

  if (res.status === 409 && res.data.conflict) {
    const overwrite = window.confirm('File changed on disk. Overwrite it with your version?');
    if (overwrite) {
      return handleSave({ force: true });
    }
    return false;
  }

  showToast(`Save failed${res.data?.error ? `: ${res.data.error}` : ''}`, 2800);
  return false;
}

function cycleTheme() {
  const order = ['auto', 'light', 'dark'];
  state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
  applyPrefs();
  savePrefs();
  showToast(`Theme: ${state.theme}`);
}

function toggleFont() {
  state.font = state.font === 'sans' ? 'serif' : 'sans';
  applyPrefs();
  savePrefs();
  showToast(`Font: ${state.font === 'sans' ? 'Sans-serif' : 'Serif'}`);
}

function toggleFocus() {
  state.focusMode = !state.focusMode;
  applyPrefs();
  showToast(state.focusMode ? 'Focus mode on' : 'Focus mode off');
}

function toggleVim() {
  state.vim = !state.vim;
  state.vimSubMode = 'normal';
  applyPrefs();
  savePrefs();
  editor?.setVimMode(state.vim);
  showToast(state.vim ? 'Vim mode on' : 'Vim mode off');
}

function handleExCommand(name, arg) {
  switch (name) {
    case 'read':
      setMode('read');
      showToast('Read mode');
      break;
    case 'edit':
      setMode('edit');
      showToast('Edit mode');
      break;
    case 'theme':
      if (['auto', 'light', 'dark'].includes(arg)) {
        state.theme = arg;
        applyPrefs();
        savePrefs();
        showToast(`Theme: ${state.theme}`);
      } else {
        cycleTheme();
      }
      break;
    case 'font':
      if (['sans', 'serif'].includes(arg)) {
        state.font = arg;
        applyPrefs();
        savePrefs();
        showToast(`Font: ${state.font === 'sans' ? 'Sans-serif' : 'Serif'}`);
      } else {
        toggleFont();
      }
      break;
    case 'focus':
      toggleFocus();
      break;
    case 'export':
      exportStandaloneHtml(state.name, editor.getValue());
      showToast('Exported HTML');
      break;
    // case 'print':
    //   if (state.mode !== 'read') setMode('read');
    //   setTimeout(() => window.print(), 80);
    //   break;
    case 'copy':
      navigator.clipboard.writeText(editor.getValue()).then(() => showToast('Copied Markdown'));
      break;
    case 'palette':
      window.dispatchEvent(new CustomEvent('md:open-palette'));
      break;
    case 'find':
      fuzzyFinder?.open();
      break;
    case 'buffers':
      window.dispatchEvent(new CustomEvent('md:open-buffers'));
      break;
    case 'bnext':
      cycleBuffer(1);
      break;
    case 'bprev':
      cycleBuffer(-1);
      break;
    case 'bdelete':
      closeCurrentBuffer(arg === '!');
      break;
    case 'new':
      createNewBuffer();
      break;
    case 'noh':
      showToast('Highlight cleared', 1200);
      break;
  }
}

function currentDocDir() {
  if (!state.path) return '';
  const idx = Math.max(state.path.lastIndexOf('\\'), state.path.lastIndexOf('/'));
  return idx >= 0 ? state.path.slice(0, idx) : '';
}

function saveActiveBufferSnapshot() {
  if (!editor || activeBufId == null) return;
  const cur = buffers.find((b) => b.id === activeBufId);
  if (!cur) return;
  cur.content = editor.getValue();
  cur.savedContent = state.savedContent;
  cur.dirty = state.dirty;
  cur.name = state.name;
  cur.path = state.path;
  cur.hasPath = state.hasPath;
  cur.mtimeMs = state.mtimeMs;
  cur.cursorPos = editor.view.state.selection.main.head;
}

async function activateBuffer(buf) {
  if (!buf || !editor) return;
  saveActiveBufferSnapshot();

  // Keep Rust backend file_path / base_dir in sync with the active buffer
  if (buf.hasPath && buf.path) {
    try {
      await openFileOnServer(buf.path, false);
    } catch {
      // File may have been moved externally; still show buffer content safely
    }
  } else {
    try {
      await newDraftOnServer();
    } catch {
      // ignore
    }
  }

  activeBufId = buf.id;
  state.name = buf.name;
  state.path = buf.path;
  state.hasPath = buf.hasPath;
  state.mtimeMs = buf.mtimeMs;
  state.savedContent = buf.savedContent;
  state.dirty = buf.dirty;

  editor.setValue(buf.content);
  const clamped = Math.max(0, Math.min(buf.cursorPos || 0, editor.view.state.doc.length));
  editor.view.dispatch({ selection: { anchor: clamped }, scrollIntoView: true });
  refreshPreview(true);
  updateOutline(clamped);
  updateHud();
  editor.view.focus();
}

async function createNewBuffer() {
  saveActiveBufferSnapshot();
  const data = await newDraftOnServer().catch(() => null);
  const name = data?.name || 'Untitled.md';
  const path = data?.path || '';
  const buf = {
    id: nextBufId++,
    name,
    path,
    hasPath: false,
    content: '',
    savedContent: '',
    mtimeMs: null,
    dirty: false,
    cursorPos: 0,
  };
  buffers.push(buf);
  await activateBuffer(buf);
  showToast(`New buffer: ${buf.name}`);
}

function cycleBuffer(step) {
  if (buffers.length <= 1) {
    showToast('Only 1 buffer open', 1200);
    return;
  }
  const idx = buffers.findIndex((b) => b.id === activeBufId);
  const next = buffers[(idx + step + buffers.length) % buffers.length];
  activateBuffer(next);
}

async function closeCurrentBuffer(force = false) {
  const idx = buffers.findIndex((b) => b.id === activeBufId);
  if (idx === -1) return;
  const cur = buffers[idx];
  if (state.dirty && !force) {
    const ok = window.confirm(`Buffer "${cur.name}" has unsaved changes. Close anyway?`);
    if (!ok) return;
  }
  buffers.splice(idx, 1);
  if (!buffers.length) {
    await createNewBuffer();
    return;
  }
  const next = buffers[Math.min(idx, buffers.length - 1)];
  activeBufId = null; // avoid saving deleted buffer snapshot
  await activateBuffer(next);
}

async function handleOpenFile(filePath, create = false) {
  saveActiveBufferSnapshot();

  // Reuse existing buffer if this path is already open
  const existing = buffers.find(
    (b) => b.hasPath && b.path && b.path.toLowerCase() === filePath.toLowerCase()
  );
  if (existing) {
    await activateBuffer(existing);
    showToast(`Switched to ${existing.name}`);
    return;
  }

  try {
    const data = await openFileOnServer(filePath, create);
    const buf = {
      id: nextBufId++,
      name: data.name || 'Untitled.md',
      path: data.path || filePath,
      hasPath: true,
      content: data.content || '',
      savedContent: data.content || '',
      mtimeMs: data.mtimeMs ?? null,
      dirty: false,
      cursorPos: 0,
    };
    buffers.push(buf);
    await activateBuffer(buf);
    showToast(data.exists ? `Opened ${state.name}` : `New file: ${state.name}`);
  } catch (err) {
    showToast(err.message || 'Failed to open file', 2800);
  }
}

function getCommands() {
  const cmds = [
    { label: 'Find File…', hint: 'Ctrl/Cmd+P', run: () => fuzzyFinder?.open() },
    { label: 'Open File…', hint: 'Ctrl/Cmd+O', run: () => filePicker?.open(currentDocDir()) },
    { label: 'New Draft', hint: ':new', run: () => createNewBuffer() },
    { label: 'Sketch / Draw…', hint: '/draw', run: () => sketchpad?.open() },
    { label: 'Save', hint: 'Ctrl/Cmd+S', run: () => handleSave() },
    { label: 'Mode: Edit (Split)', hint: 'Ctrl/Cmd+E', run: () => setMode('edit') },
    { label: 'Mode: Read', hint: 'Ctrl/Cmd+E', run: () => setMode('read') },
    { label: `Vim Mode: ${state.vim ? 'Off' : 'On'}`, hint: state.vim ? 'Active' : 'Off', run: () => toggleVim() },
    { label: 'Toggle Focus Mode', hint: 'Ctrl/Cmd+\\', run: () => toggleFocus() },
    { label: `Theme: cycle (now ${state.theme})`, hint: 'Auto / Light / Dark', run: () => cycleTheme() },
    { label: `Font: switch to ${state.font === 'sans' ? 'Serif' : 'Sans-serif'}`, hint: '', run: () => toggleFont() },
    {
      label: 'Export standalone HTML',
      hint: '.html',
      run: () => {
        exportStandaloneHtml(state.name, editor.getValue());
        showToast('Exported HTML');
      },
    },
    {
      label: 'Copy Markdown',
      hint: '',
      run: async () => {
        await navigator.clipboard.writeText(editor.getValue());
        showToast('Copied Markdown');
      },
    },
  ];

  // Append open buffers so switching between drafts & files is effortless
  if (buffers.length > 1) {
    saveActiveBufferSnapshot();
    buffers.forEach((b, idx) => {
      const mark = b.id === activeBufId ? '● ' : '';
      const dirty = b.dirty ? ' [unsaved]' : '';
      cmds.unshift({
        label: `Buffer ${idx + 1}: ${mark}${b.name}${dirty}`,
        hint: b.id === activeBufId ? 'active' : ':b',
        run: () => activateBuffer(b),
      });
    });
  }

  return cmds;
}

async function init() {
  const palette = createCommandPalette(getCommands);
  filePicker = createFilePicker({
    getDocDir: () => currentDocDir(),
    onOpenFile: (path, create) => handleOpenFile(path, create),
    onInsertImage: (snippet) => {
      if (!editor) return;
      const sel = editor.view.state.selection.main;
      editor.view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: snippet },
        selection: { anchor: sel.from + snippet.length },
        scrollIntoView: true,
      });
      editor.view.focus();
      showToast('Image link inserted');
    },
    onNotify: (msg) => showToast(msg),
  });
  fuzzyFinder = createFuzzyFinder({
    onOpenFile: (path, create) => handleOpenFile(path, create),
    onNotify: (msg) => showToast(msg),
  });
  sketchpad = createSketchpad({
    onInsert: (snippet, meta) => {
      if (meta?.updated) {
        // Cache-bust the updated SVG in preview & Read mode
        const bust = `&v=${Date.now()}`;
        for (const img of document.querySelectorAll('img.is-svg-sketch')) {
          if (img.dataset.rawSrc === meta.relPath) {
            img.src = assetUrl(meta.relPath) + bust;
          }
        }
        showToast('Sketch updated');
        editor?.view.focus();
        return;
      }
      if (!editor) return;
      const sel = editor.view.state.selection.main;
      editor.view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: snippet },
        selection: { anchor: sel.from + snippet.length },
        scrollIntoView: true,
      });
      editor.view.focus();
      showToast('Sketch inserted');
    },
    onNotify: (msg) => showToast(msg),
  });

  // Double-click any embedded .svg sketch in Preview or Read mode to re-edit it
  document.getElementById('reader-host').addEventListener('dblclick', async (e) => {
    const img = e.target.closest('img.is-svg-sketch');
    if (!img || !img.dataset.rawSrc) return;
    e.preventDefault();
    const relPath = img.dataset.rawSrc;
    try {
      const res = await fetch(`${assetUrl(relPath)}&v=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to load sketch');
      const svgText = await res.text();
      const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
      const meta = doc.querySelector('metadata#md-sketch-data');
      if (!meta || !meta.textContent) {
        showToast('Not an editable md sketch');
        return;
      }
      const parsed = JSON.parse(meta.textContent);
      if (!Array.isArray(parsed.elements)) {
        showToast('Invalid sketch metadata');
        return;
      }
      sketchpad.open({ relPath, elements: parsed.elements });
    } catch (err) {
      showToast(err.message || 'Cannot open sketch for editing');
    }
  });
  attachExAutocomplete();

  let serverCfg = { hasFile: false };
  let docData;
  try {
    [serverCfg, docData] = await Promise.all([fetchConfig(), fetchDoc()]);
  } catch (err) {
    showToast(err.message, 3500);
    docData = { content: '', name: 'Untitled.md', path: '', hasPath: false, mtimeMs: null };
  }
  loadPrefs(serverCfg);

  state.name = docData.name || 'Untitled.md';
  state.path = docData.path || '';
  state.hasPath = Boolean(docData.hasPath);
  state.mtimeMs = docData.mtimeMs ?? null;
  state.savedContent = docData.content || '';

  let initialContent = state.savedContent;
  try {
    const draft = localStorage.getItem(draftKey());
    if (draft !== null && draft !== state.savedContent) {
      if (window.confirm('Recover unsaved local draft?')) {
        initialContent = draft;
      } else {
        localStorage.removeItem(draftKey());
      }
    }
  } catch {
    // ignore
  }

  state.dirty = initialContent !== state.savedContent;

  const initialBuf = {
    id: nextBufId++,
    name: state.name,
    path: state.path,
    hasPath: state.hasPath,
    content: initialContent,
    savedContent: state.savedContent,
    mtimeMs: state.mtimeMs,
    dirty: state.dirty,
    cursorPos: 0,
  };
  buffers = [initialBuf];
  activeBufId = initialBuf.id;

  window.addEventListener('md:open-palette', () => palette.open());
  window.addEventListener('md:open-buffers', () => palette.open());

  editor = createEditor({
    container: document.getElementById('editor-host'),
    initialDoc: initialContent,
    initialVim: state.vim,
    slash: state.slash,
    debug: state.debug,
    onSave: () => handleSave(),
    onQuit: (force) => handleQuit(force),
    onSaveAndQuit: () => handleSaveAndQuit(),
    onCommand: (name, arg) => handleExCommand(name, arg),
    onNotify: (msg) => showToast(msg),
    onOpenDraw: () => sketchpad?.open(),
    onVimModeChange: (subMode) => {
      state.vimSubMode = subMode || 'normal';
      updateVimBadge();
    },
    onDocChange: (text) => {
      state.dirty = text !== state.savedContent;
      document.body.classList.add('is-typing');
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        document.body.classList.remove('is-typing');
      }, 900);
      try {
        if (state.dirty) {
          localStorage.setItem(draftKey(), text);
        } else {
          localStorage.removeItem(draftKey());
        }
      } catch {
        // ignore
      }
      refreshPreview(false);
      updateHud();
    },
    onSelectionChange: (cmState) => {
      updateOutline(cmState.selection.main.head);
      requestAnimationFrame(() => {
        keepCursorComfortable();
        updatePreviewSync(cmState);
      });
    },
  });

  setupScrollSync();
  refreshPreview(true);
  updateHud();
  updateOutline(0);

  window.addEventListener(
    'mousemove',
    () => {
      document.body.classList.remove('is-typing');
    },
    { passive: true }
  );

  document.getElementById('btn-file').addEventListener('click', () => filePicker.open(currentDocDir()));
  document.getElementById('btn-palette').addEventListener('click', () => palette.open());
  document.getElementById('btn-mode').addEventListener('click', () => {
    setMode(state.mode === 'read' ? 'edit' : 'read');
  });

  const readExBar = document.getElementById('read-ex-bar');
  const readExInput = document.getElementById('read-ex-input');

  function openReadEx() {
    if (!readExBar || !readExInput) return;
    readExBar.hidden = false;
    readExInput.value = '';
    setTimeout(() => readExInput.focus(), 0);
  }

  function closeReadEx() {
    if (!readExBar) return;
    readExBar.hidden = true;
    readExInput.value = '';
  }

  function runReadEx(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parts = trimmed.split(/\s+/);
    let cmd = parts[0];
    const arg = (parts[1] || '').toLowerCase();
    const force = cmd.endsWith('!');
    if (force) cmd = cmd.slice(0, -1);

    if (cmd === 'w' || cmd === 'write') {
      handleSave();
    } else if (cmd === 'q' || cmd === 'quit') {
      handleQuit(force);
    } else if (cmd === 'wq') {
      handleSaveAndQuit();
    } else if (cmd === 'e' || cmd === 'ed' || cmd === 'edit') {
      handleExCommand('edit', arg);
    } else if (cmd === 're' || cmd === 'read' || cmd === 'prev' || cmd === 'preview') {
      handleExCommand('read', arg);
    } else if (cmd === 'th' || cmd === 'theme') {
      handleExCommand('theme', arg);
    } else if (cmd === 'fo' || cmd === 'font') {
      handleExCommand('font', arg);
    } else if (cmd === 'foc' || cmd === 'focus') {
      handleExCommand('focus', arg);
    } else if (cmd === 'exp' || cmd === 'export') {
      handleExCommand('export', arg);
    // } else if (cmd === 'pr' || cmd === 'print') {
    //   handleExCommand('print', arg);
    } else if (cmd === 'cop' || cmd === 'copy') {
      handleExCommand('copy', arg);
    } else if (cmd === 'pal' || cmd === 'palette') {
      handleExCommand('palette', arg);
    } else if (cmd === 'fi' || cmd === 'find') {
      handleExCommand('find', arg);
    } else if (cmd === 'ls' || cmd === 'buf' || cmd === 'buffers') {
      handleExCommand('buffers', arg);
    } else if (cmd === 'bn' || cmd === 'bnext') {
      handleExCommand('bnext', arg);
    } else if (cmd === 'bp' || cmd === 'bprev') {
      handleExCommand('bprev', arg);
    } else if (cmd === 'bd' || cmd === 'bdelete') {
      handleExCommand('bdelete', force ? '!' : arg);
    } else if (cmd === 'new') {
      handleExCommand('new', arg);
    } else {
      showToast(`Unknown command: :${trimmed}`, 1800);
    }
  }

  readExInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeReadEx();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const val = readExInput.value;
      closeReadEx();
      runReadEx(val);
    }
  });

  // Vim navigation inside Read mode (j/k, gg/G, Ctrl+d/u, :)
  let pendingG = false;
  let pendingGTimer = null;

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSave();
    } else if (mod && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      fuzzyFinder.isOpen() ? fuzzyFinder.close() : fuzzyFinder.open();
    } else if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      filePicker.isOpen() ? filePicker.close() : filePicker.open(currentDocDir());
    } else if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.isOpen() ? palette.close() : palette.open();
    } else if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      setMode(state.mode === 'read' ? 'edit' : 'read');
    } else if (mod && e.key === '\\') {
      e.preventDefault();
      toggleFocus();
    } else if (
      state.mode === 'read' &&
      state.vim &&
      !palette.isOpen() &&
      readExBar?.hidden &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
    ) {
      const half = Math.max(200, window.innerHeight * 0.45);
      if (e.key === 'j' && !mod && !e.altKey) {
        e.preventDefault();
        window.scrollBy({ top: 96, behavior: 'auto' });
      } else if (e.key === 'k' && !mod && !e.altKey) {
        e.preventDefault();
        window.scrollBy({ top: -96, behavior: 'auto' });
      } else if ((e.key === 'd' && e.ctrlKey) || (e.key === 'd' && !mod && !e.altKey)) {
        e.preventDefault();
        window.scrollBy({ top: half, behavior: 'auto' });
      } else if ((e.key === 'u' && e.ctrlKey) || (e.key === 'u' && !mod && !e.altKey)) {
        e.preventDefault();
        window.scrollBy({ top: -half, behavior: 'auto' });
      } else if (e.key === 'G' && !mod && !e.altKey) {
        e.preventDefault();
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
      } else if (e.key === 'g' && !mod && !e.altKey) {
        e.preventDefault();
        if (pendingG) {
          pendingG = false;
          clearTimeout(pendingGTimer);
          window.scrollTo({ top: 0, behavior: 'auto' });
        } else {
          pendingG = true;
          clearTimeout(pendingGTimer);
          pendingGTimer = setTimeout(() => { pendingG = false; }, 600);
        }
      } else if (e.key === ':' && !mod && !e.altKey) {
        e.preventDefault();
        openReadEx();
      } else if (e.key === 'Escape') {
        pendingG = false;
      }
    }
  });

  window.addEventListener('beforeunload', (e) => {
    saveActiveBufferSnapshot();
    if (buffers.some((b) => b.dirty)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Lifecycle sync: cancel pending exit on load/refresh, notify on close
  let missedPings = 0;
  let disconnectedShown = false;
  const ping = async () => {
    try {
      const ok = await sendPing();
      if (ok) {
        missedPings = 0;
        disconnectedShown = false;
        return;
      }
      missedPings++;
    } catch {
      missedPings++;
    }
    if (missedPings >= 2 && !disconnectedShown) {
      disconnectedShown = true;
      showToast('Disconnected from md server — your text is still safe here', 4000);
    }
  };
  ping();
  setInterval(ping, 5000);
  window.addEventListener('pagehide', () => {
    sendBye();
  });

  editor.view.focus();
}

init();
