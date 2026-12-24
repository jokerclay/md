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
        render();
      });
      li.addEventListener('click', () => {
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
