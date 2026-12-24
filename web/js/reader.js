import { assetUrl } from './api.js';

export function renderReading(container, markdownText) {
  const marked = window.marked;
  if (!marked) {
    container.textContent = markdownText;
    return;
  }

  marked.setOptions({
    gfm: true,
    breaks: false,
  });

  const tokens = marked.lexer(markdownText || '');
  const lineRanges = [];
  let cursorLine = 1;
  for (const token of tokens) {
    const raw = token.raw || '';
    const lineCount = (raw.match(/\n/g) || []).length;
    const start = cursorLine;
    const end = Math.max(start, cursorLine + lineCount - (raw.endsWith('\n') ? 1 : 0));
    if (token.type !== 'space' && token.type !== 'def') {
      lineRanges.push({ start, end });
    }
    cursorLine += lineCount;
  }

  container.innerHTML = marked.parser(tokens);

  // Tag top-level rendered blocks with their 1-based source line ranges
  const children = container.children;
  const count = Math.min(children.length, lineRanges.length);
  for (let i = 0; i < count; i++) {
    children[i].dataset.lineStart = String(lineRanges[i].start);
    children[i].dataset.lineEnd = String(lineRanges[i].end);
  }

  // Rewrite relative image/media paths through the secure local asset endpoint
  for (const img of container.querySelectorAll('img')) {
    const raw = img.getAttribute('src');
    if (raw) {
      img.setAttribute('src', assetUrl(raw));
      if (/\.svg(?:[?#]|$)/i.test(raw) && !/^(https?:|data:)/i.test(raw.trim())) {
        img.dataset.rawSrc = raw.trim();
        img.classList.add('is-svg-sketch');
        img.title = 'Double-click to edit sketch';
      }
    }
  }

  // Open external links cleanly in a new tab
  for (const a of container.querySelectorAll('a')) {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  }

  // Assign stable IDs to headings for outline navigation
  let idx = 0;
  for (const h of container.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    h.id = `md-h-${idx++}`;
  }
}

export function syncPreviewHighlight(container, startLine, endLine, hasSelection, pane) {
  if (!container) return;
  let firstActive = null;

  for (const el of container.children) {
    const s = Number(el.dataset.lineStart);
    const e = Number(el.dataset.lineEnd);
    const matches = s && e && startLine <= e && endLine >= s;

    if (matches) {
      if (hasSelection) {
        el.classList.add('is-selected-block');
        el.classList.remove('is-active-block');
      } else {
        el.classList.add('is-active-block');
        el.classList.remove('is-selected-block');
      }
      if (!firstActive) firstActive = el;
    } else {
      el.classList.remove('is-active-block', 'is-selected-block');
    }
  }

  if (firstActive && pane) {
    const pRect = pane.getBoundingClientRect();
    const bRect = firstActive.getBoundingClientRect();
    const margin = Math.max(88, pRect.height * 0.22);
    if (bRect.top < pRect.top + margin) {
      pane.scrollTop += bRect.top - (pRect.top + margin);
    } else if (bRect.bottom > pRect.bottom - margin) {
      const target =
        bRect.height > pRect.height - margin * 2
          ? bRect.top - (pRect.top + margin)
          : bRect.bottom - (pRect.bottom - margin);
      pane.scrollTop += target;
    }
  }
}

export function exportStandaloneHtml(title, markdownText) {
  const marked = window.marked;
  const bodyHtml = marked ? marked.parse(markdownText || '') : `<pre>${escapeHtml(markdownText)}</pre>`;
  const docTitle = title.replace(/\.md$/i, '') || 'Document';

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      padding: 64px 24px 96px;
      background: #FAFAFA;
      color: #18181B;
      font-family: system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif;
      font-size: 16px;
      line-height: 1.75;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #141416; color: #E4E4E7; }
      blockquote { color: #A1A1AA; border-left-color: rgba(255,255,255,0.16); }
      code, pre { background: rgba(255,255,255,0.06); }
      h2, th, td { border-bottom-color: rgba(255,255,255,0.10); }
      a { color: #6A9BC7; }
    }
    main { max-width: 720px; margin: 0 auto; }
    h1, h2, h3, h4 { font-weight: 650; line-height: 1.32; letter-spacing: -0.02em; margin: 1.6em 0 0.6em; }
    h1 { font-size: 2em; margin-top: 0; }
    h2 { font-size: 1.45em; padding-bottom: 0.25em; border-bottom: 1px solid rgba(24,24,27,0.08); }
    p { margin: 0.85em 0; }
    a { color: #2F5D8A; text-underline-offset: 3px; }
    blockquote { margin: 1.2em 0; padding: 0.1em 0 0.1em 16px; border-left: 2px solid rgba(24,24,27,0.16); color: #52525B; }
    code { font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace; font-size: 0.87em; background: rgba(24,24,27,0.045); padding: 0.12em 0.38em; border-radius: 5px; }
    pre { background: rgba(24,24,27,0.045); padding: 16px 18px; border-radius: 8px; overflow-x: auto; line-height: 1.6; }
    pre code { background: none; padding: 0; }
    table { width: 100%; border-collapse: collapse; margin: 1.4em 0; font-size: 0.94em; }
    th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid rgba(24,24,27,0.08); }
    img { max-width: 100%; height: auto; border-radius: 6px; }
    hr { border: none; border-top: 1px solid rgba(24,24,27,0.14); margin: 2em 0; }
    @media print { body { padding: 0; background: #fff; color: #111; } }
  </style>
</head>
<body>
  <main>${bodyHtml}</main>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${docTitle}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
