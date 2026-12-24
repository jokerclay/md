import { fetchFs, findFiles } from './api.js';

let toastTimer = null;

export function showToast(message, duration = 1800) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, duration);
}

export function renderOutline(items, activeIndex, onSelect) {
  const ticksEl = document.getElementById('outline-ticks');
  const popEl = document.getElementById('outline-popover');
  if (!ticksEl || !popEl) return;

  ticksEl.innerHTML = '';
  popEl.innerHTML = '';

  if (!items.length) return;

  items.forEach((item, idx) => {
    const tick = document.createElement('div');
    tick.className = `outline-tick lvl-${item.level}${idx === activeIndex ? ' is-active' : ''}`;
    tick.title = item.text;
    tick.addEventListener('click', () => onSelect(item, idx));
    ticksEl.appendChild(tick);

    const btn = document.createElement('button');
    btn.className = `outline-item lvl-${item.level}${idx === activeIndex ? ' is-active' : ''}`;
    btn.textContent = item.text;
    btn.addEventListener('click', () => onSelect(item, idx));
    popEl.appendChild(btn);
  });
}

export function createCommandPalette(getCommands) {
  const backdrop = document.getElementById('palette-backdrop');
  const input = document.getElementById('palette-input');
  const list = document.getElementById('palette-list');

  let filtered = [];
  let selected = 0;

  function updatePaletteSelection() {
    Array.from(list.children).forEach((el, idx) => {
      const isSel = idx === selected;
      el.classList.toggle('is-selected', isSel);
      el.setAttribute('aria-selected', isSel ? 'true' : 'false');
    });
  }

  function render() {
    list.innerHTML = '';
    filtered.forEach((cmd, idx) => {
      const li = document.createElement('li');
      li.className = `palette-item${idx === selected ? ' is-selected' : ''}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', idx === selected ? 'true' : 'false');

      const label = document.createElement('span');
      label.textContent = cmd.label;
      li.appendChild(label);

      if (cmd.hint) {
        const hint = document.createElement('span');
        hint.className = 'palette-hint';
        hint.textContent = cmd.hint;
        li.appendChild(hint);
      }

      li.addEventListener('mouseenter', () => {
        selected = idx;
        updatePaletteSelection();
      });
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        close();
        cmd.run();
      });
      list.appendChild(li);
    });
  }

  function filter(query) {
    const q = query.trim().toLowerCase();
    const all = getCommands();
    filtered = q
      ? all.filter((c) => c.label.toLowerCase().includes(q) || (c.hint || '').toLowerCase().includes(q))
      : all;
    selected = 0;
    render();
  }

  function open() {
    backdrop.hidden = false;
    input.value = '';
    filter('');
    setTimeout(() => input.focus(), 0);
  }

  function close() {
    backdrop.hidden = true;
  }

  function isOpen() {
    return !backdrop.hidden;
  }

  input.addEventListener('input', () => filter(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) {
        selected = (selected + 1) % filtered.length;
        render();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) {
        selected = (selected - 1 + filtered.length) % filtered.length;
        render();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = filtered[selected];
      if (cmd) {
        close();
        cmd.run();
      }
    }
  });

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });

  return { open, close, isOpen };
}

const EX_COMMANDS = [
  { name: 'write', short: 'w', desc: 'Save file' },
  { name: 'quit', short: 'q', desc: 'Quit' },
  { name: 'wq', short: '', desc: 'Save and quit' },
  { name: 'read', short: 're', desc: 'Read mode' },
  { name: 'preview', short: 'prev', desc: 'Read mode' },
  { name: 'edit', short: 'ed', desc: 'Edit split mode' },
  { name: 'theme', short: 'th', desc: 'Cycle or set theme', args: ['auto', 'light', 'dark'] },
  { name: 'font', short: 'fo', desc: 'Toggle or set font', args: ['sans', 'serif'] },
  { name: 'focus', short: 'foc', desc: 'Toggle focus mode' },
  { name: 'export', short: 'exp', desc: 'Export standalone HTML' },
  // { name: 'print', short: 'pr', desc: 'Print / PDF' },
  { name: 'copy', short: 'cop', desc: 'Copy Markdown' },
  { name: 'palette', short: 'pal', desc: 'Open command palette' },
  { name: 'find', short: 'fi', desc: 'Fuzzy find files' },
  { name: 'ls', short: '', desc: 'List / switch buffers' },
  { name: 'buffers', short: 'buf', desc: 'List / switch buffers' },
  { name: 'bnext', short: 'bn', desc: 'Next buffer' },
  { name: 'bprev', short: 'bp', desc: 'Previous buffer' },
  { name: 'bdelete', short: 'bd', desc: 'Close current buffer' },
  { name: 'new', short: '', desc: 'New untitled draft' },
  { name: 'nohlsearch', short: 'noh', desc: 'Clear search highlight' },
];

export function attachExAutocomplete() {
  const listEl = document.getElementById('ex-suggest');
  if (!listEl) return;

  let activeInput = null;
  let hasColonPrefix = false;
  let matches = [];
  let selected = -1;

  function hide() {
    listEl.hidden = true;
    matches = [];
    selected = -1;
  }

  function computeMatches(raw) {
    const text = raw.replace(/^\s+/, '');
    const spaceIdx = text.indexOf(' ');
    if (spaceIdx === -1) {
      const q = text.toLowerCase();
      return EX_COMMANDS.filter(
        (c) => c.name.startsWith(q) || (c.short && c.short.startsWith(q)) || (!q)
      ).map((c) => ({
        fill: c.name,
        label: c.short ? `${c.name} (${c.short})` : c.name,
        desc: c.desc,
      }));
    }
    const cmdName = text.slice(0, spaceIdx).toLowerCase();
    const argQ = text.slice(spaceIdx + 1).trimStart().toLowerCase();
    const cmd = EX_COMMANDS.find((c) => c.name === cmdName || c.short === cmdName);
    if (!cmd || !cmd.args) return [];
    return cmd.args
      .filter((a) => a.startsWith(argQ))
      .map((a) => ({
        fill: `${cmd.name} ${a}`,
        label: `${cmd.name} ${a}`,
        desc: cmd.desc,
      }));
  }

  function render() {
    if (!matches.length) {
      hide();
      return;
    }
    listEl.innerHTML = '';
    matches.forEach((m, idx) => {
      const li = document.createElement('li');
      li.className = `ex-suggest-item${idx === selected ? ' is-selected' : ''}`;
      li.setAttribute('role', 'option');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = m.label;
      const descSpan = document.createElement('span');
      descSpan.className = 'ex-suggest-desc';
      descSpan.textContent = m.desc;
      li.appendChild(nameSpan);
      li.appendChild(descSpan);
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (!activeInput) return;
        activeInput.value = m.fill;
        activeInput.focus();
        selected = idx;
        render();
      });
      listEl.appendChild(li);
    });
    listEl.hidden = false;
  }

  function isExInput(el) {
    if (!(el instanceof HTMLInputElement)) return false;
    if (el.id === 'read-ex-input') {
      hasColonPrefix = false;
      return true;
    }
    const panel = el.closest('.cm-vim-panel');
    if (panel && panel.textContent?.trimStart().startsWith(':')) {
      hasColonPrefix = true;
      return true;
    }
    return false;
  }

  function updateFromInput(el) {
    activeInput = el;
    matches = computeMatches(el.value);
    selected = -1;
    render();
  }

  document.addEventListener('focusin', (e) => {
    if (isExInput(e.target)) {
      updateFromInput(e.target);
    }
  });

  document.addEventListener('focusout', (e) => {
    if (e.target === activeInput) {
      setTimeout(hide, 120);
    }
  });

  document.addEventListener('input', (e) => {
    if (isExInput(e.target)) {
      updateFromInput(e.target);
    }
  });

  document.addEventListener(
    'keydown',
    (e) => {
      if (!activeInput || document.activeElement !== activeInput || !isExInput(activeInput)) {
        return;
      }
      if (e.key === 'Escape') {
        hide();
        return;
      }
      if (!matches.length) return;

      if (e.key === 'Tab' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (selected === -1) {
          selected = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? matches.length - 1 : 0;
        } else {
          const dir = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
          selected = (selected + dir + matches.length) % matches.length;
        }
        activeInput.value = matches[selected].fill;
        render();
        const item = listEl.children[selected];
        item?.scrollIntoView({ block: 'nearest' });
      }
    },
    true
  );
}

export function createFilePicker({ getDocDir, onOpenFile, onInsertImage, onNotify }) {
  const backdrop = document.getElementById('picker-backdrop');
  const dirEl = document.getElementById('picker-dir');
  const filterBtn = document.getElementById('picker-filter-btn');
  const input = document.getElementById('picker-input');
  const list = document.getElementById('picker-list');

  let currentDir = '';
  let parentDir = null;
  let rawEntries = [];
  let visible = [];
  let selected = 0;
  let mdOnly = true;

  function toRelPath(fromDir, targetPath) {
    const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const fromParts = norm(fromDir).split('/').filter(Boolean);
    const toParts = norm(targetPath).split('/').filter(Boolean);
    if (
      fromParts.length &&
      toParts.length &&
      fromParts[0].toLowerCase() !== toParts[0].toLowerCase() &&
      fromParts[0].includes(':')
    ) {
      return targetPath.replace(/\\/g, '/');
    }
    let i = 0;
    while (
      i < fromParts.length &&
      i < toParts.length &&
      fromParts[i].toLowerCase() === toParts[i].toLowerCase()
    ) {
      i++;
    }
    const ups = fromParts.length - i;
    const rest = toParts.slice(i);
    if (ups === 0) return `./${rest.join('/')}`;
    return `${'../'.repeat(ups)}${rest.join('/')}`;
  }

  function joinPath(dir, name) {
    const sep = dir.includes('\\') ? '\\' : '/';
    return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
  }

  function computeVisible() {
    const q = input.value.trim().toLowerCase();
    const out = [];

    if (parentDir && !q) {
      out.push({ name: '..', path: parentDir, isDir: true, kind: 'parent', tag: 'parent' });
    }

    for (const e of rawEntries) {
      if (mdOnly && !e.isDir && e.kind !== 'md' && e.kind !== 'image' && e.name.toLowerCase().endsWith('.txt') === false) {
        continue;
      }
      if (q && !e.name.toLowerCase().includes(q)) continue;
      let tag = '';
      if (e.isDir) tag = 'dir';
      else if (e.kind === 'image') tag = 'insert image';
      else if (e.kind === 'other') tag = 'unsupported';
      out.push({ ...e, tag });
    }

    const typed = input.value.trim();
    if (typed && !typed.includes('/') && !typed.includes('\\')) {
      const exact = rawEntries.some((e) => e.name.toLowerCase() === typed.toLowerCase());
      const exactWithMd = rawEntries.some((e) => e.name.toLowerCase() === `${typed.toLowerCase()}.md`);
      if (!exact && !exactWithMd) {
        const fileName = /\.[a-z0-9]+$/i.test(typed) ? typed : `${typed}.md`;
        out.push({
          name: `Create "${fileName}"`,
          path: joinPath(currentDir, fileName),
          isDir: false,
          kind: 'create',
          tag: 'new file',
        });
      }
    }

    visible = out;
    selected = Math.min(selected, Math.max(0, visible.length - 1));
  }

  function renderBreadcrumbs(dir) {
    dirEl.innerHTML = '';
    dirEl.title = dir;
    const isWin = dir.includes('\\');
    const sep = isWin ? '\\' : '/';
    const parts = dir.split(sep).filter(Boolean);
    let acc = isWin ? '' : '/';

    if (!isWin) {
      const rootBtn = document.createElement('button');
      rootBtn.type = 'button';
      rootBtn.className = 'picker-crumb';
      rootBtn.textContent = '/';
      rootBtn.addEventListener('click', () => loadDir('/'));
      dirEl.appendChild(rootBtn);
    }

    parts.forEach((part, idx) => {
      if (isWin) {
        acc = idx === 0 ? `${part}\\` : `${acc}${part}\\`;
      } else {
        acc = acc === '/' ? `/${part}` : `${acc}/${part}`;
      }
      const target = idx === 0 && isWin ? acc : acc.replace(/[\\/]+$/, '') || acc;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-crumb';
      btn.textContent = part;
      btn.addEventListener('click', () => loadDir(target));
      dirEl.appendChild(btn);

      if (idx < parts.length - 1) {
        const s = document.createElement('span');
        s.className = 'picker-crumb-sep';
        s.textContent = sep;
        dirEl.appendChild(s);
      }
    });
  }

  function updatePickerSelection() {
    Array.from(list.children).forEach((el, idx) => {
      el.classList.toggle('is-selected', idx === selected);
    });
  }

  function render() {
    list.innerHTML = '';
    visible.forEach((item, idx) => {
      const li = document.createElement('li');
      const cls = ['picker-item'];
      if (idx === selected) cls.push('is-selected');
      if (item.isDir) cls.push('is-dir');
      if (item.kind === 'other') cls.push('is-dim');
      li.className = cls.join(' ');
      li.setAttribute('role', 'option');

      const nameEl = document.createElement('span');
      nameEl.textContent = item.isDir && item.kind !== 'parent' ? `${item.name}/` : item.name;
      li.appendChild(nameEl);

      if (item.tag) {
        const tagEl = document.createElement('span');
        tagEl.className = 'picker-tag';
        tagEl.textContent = item.tag;
        li.appendChild(tagEl);
      }

      li.addEventListener('mouseenter', () => {
        selected = idx;
        updatePickerSelection();
      });
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        activate(item);
      });
      list.appendChild(li);
    });
  }

  async function loadDir(dir = '') {
    try {
      const data = await fetchFs(dir);
      currentDir = data.dir;
      parentDir = data.parent;
      rawEntries = data.entries || [];
      renderBreadcrumbs(currentDir);
      input.value = '';
      selected = 0;
      computeVisible();
      render();
    } catch (err) {
      onNotify?.(err.message || 'Failed to read directory');
    }
  }

  async function activate(item) {
    if (!item) return;
    if (item.isDir) {
      await loadDir(item.path);
      return;
    }
    if (item.kind === 'other') {
      onNotify?.('Unsupported binary file type');
      return;
    }
    if (item.kind === 'image') {
      const baseDir = getDocDir?.() || currentDir;
      const rel = toRelPath(baseDir, item.path);
      const base = item.name.replace(/\.[^.]+$/, '') || 'image';
      close();
      onInsertImage?.(`![${base}](${rel})`);
      return;
    }
    close();
    await onOpenFile?.(item.path, item.kind === 'create');
  }

  function open(dir = '') {
    backdrop.hidden = false;
    filterBtn.textContent = mdOnly ? '.md' : 'all';
    loadDir(dir);
    setTimeout(() => input.focus(), 0);
  }

  function close() {
    backdrop.hidden = true;
  }

  function isOpen() {
    return !backdrop.hidden;
  }

  filterBtn.addEventListener('click', () => {
    mdOnly = !mdOnly;
    filterBtn.textContent = mdOnly ? '.md' : 'all';
    selected = 0;
    computeVisible();
    render();
    input.focus();
  });

  input.addEventListener('input', () => {
    selected = 0;
    computeVisible();
    render();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (visible.length) {
        selected = (selected + 1) % visible.length;
        render();
        list.children[selected]?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (visible.length) {
        selected = (selected - 1 + visible.length) % visible.length;
        render();
        list.children[selected]?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Backspace' && !input.value && parentDir) {
      e.preventDefault();
      loadDir(parentDir);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activate(visible[selected]);
    }
  });

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });

  return { open, close, isOpen };
}

function appendHighlighted(container, text, query) {
  const q = query.trim().toLowerCase();
  if (!q) {
    container.textContent = text;
    return;
  }
  let qi = 0;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (qi < q.length && ch.toLowerCase() === q[qi]) {
      const span = document.createElement('span');
      span.className = 'finder-match';
      span.textContent = ch;
      frag.appendChild(span);
      qi++;
    } else {
      frag.appendChild(document.createTextNode(ch));
    }
  }
  container.appendChild(frag);
}

export function createFuzzyFinder({ onOpenFile, onNotify }) {
  const backdrop = document.getElementById('finder-backdrop');
  const rootEl = document.getElementById('finder-root');
  const filterBtn = document.getElementById('finder-filter-btn');
  const input = document.getElementById('finder-input');
  const list = document.getElementById('finder-list');

  let results = [];
  let selected = 0;
  let mdOnly = true;
  let timer = null;
  let seq = 0;

  function updateSelection() {
    Array.from(list.children).forEach((el, idx) => {
      el.classList.toggle('is-selected', idx === selected);
    });
  }

  function render(query) {
    list.innerHTML = '';
    if (!results.length) {
      const empty = document.createElement('li');
      empty.className = 'picker-item is-dim';
      empty.textContent = 'No matching files';
      list.appendChild(empty);
      return;
    }
    results.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = `picker-item${idx === selected ? ' is-selected' : ''}${item.kind === 'other' ? ' is-dim' : ''}`;
      li.setAttribute('role', 'option');

      const labelEl = document.createElement('span');
      appendHighlighted(labelEl, item.rel, query);
      li.appendChild(labelEl);

      if (item.kind === 'image') {
        const tag = document.createElement('span');
        tag.className = 'picker-tag';
        tag.textContent = 'image';
        li.appendChild(tag);
      } else if (item.kind === 'other') {
        const tag = document.createElement('span');
        tag.className = 'picker-tag';
        tag.textContent = 'binary';
        li.appendChild(tag);
      }

      li.addEventListener('mouseenter', () => {
        selected = idx;
        updateSelection();
      });
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        activate(item);
      });
      list.appendChild(li);
    });
  }

  async function runSearch() {
    const mySeq = ++seq;
    const q = input.value.trim();
    try {
      const data = await findFiles(q, !mdOnly);
      if (mySeq !== seq) return;
      rootEl.textContent = data.truncated ? `${data.root} (5000+ cap)` : data.root;
      rootEl.title = data.root;
      results = data.results || [];
      selected = 0;
      render(q);
    } catch (err) {
      if (mySeq === seq) onNotify?.(err.message || 'Search failed');
    }
  }

  function activate(item) {
    if (!item) return;
    if (item.kind === 'other') {
      onNotify?.('Unsupported binary file type');
      return;
    }
    close();
    onOpenFile?.(item.path, false);
  }

  function open() {
    backdrop.hidden = false;
    filterBtn.textContent = mdOnly ? '.md' : 'all';
    input.value = '';
    selected = 0;
    runSearch();
    setTimeout(() => input.focus(), 0);
  }

  function close() {
    clearTimeout(timer);
    backdrop.hidden = true;
  }

  function isOpen() {
    return !backdrop.hidden;
  }

  filterBtn.addEventListener('click', () => {
    mdOnly = !mdOnly;
    filterBtn.textContent = mdOnly ? '.md' : 'all';
    runSearch();
    input.focus();
  });

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 35);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (results.length) {
        selected = (selected + 1) % results.length;
        updateSelection();
        list.children[selected]?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) {
        selected = (selected - 1 + results.length) % results.length;
        updateSelection();
        list.children[selected]?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activate(results[selected]);
    }
  });

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });

  return { open, close, isOpen };
}
