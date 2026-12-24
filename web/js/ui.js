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
