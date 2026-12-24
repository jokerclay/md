const tokenMeta = document.querySelector('meta[name="md-token"]');
export const SESSION_TOKEN = tokenMeta ? tokenMeta.content : '';

export function assetUrl(rawSrc) {
  if (!rawSrc) return rawSrc;
  const trimmed = rawSrc.trim();
  if (/^(https?:|data:|blob:|mailto:|#)/i.test(trimmed)) {
    return trimmed;
  }
  const clean = trimmed.replace(/^\.?\//, '');
  const encoded = clean.split('/').map(encodeURIComponent).join('/');
  return `/asset/${encoded}?t=${encodeURIComponent(SESSION_TOKEN)}`;
}

export async function fetchConfig() {
  const res = await fetch('/api/config', {
    headers: { 'X-MD-Token': SESSION_TOKEN },
    cache: 'no-store',
  });
  if (!res.ok) {
    return { hasFile: false };
  }
  return res.json();
}

export async function findFiles(query = '', all = false) {
  const qs = `?q=${encodeURIComponent(query)}&all=${all ? '1' : '0'}`;
  const res = await fetch(`/api/find${qs}`, {
    headers: { 'X-MD-Token': SESSION_TOKEN },
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Search failed (${res.status})`);
  }
  return data;
}

export async function fetchFs(dir = '') {
  const qs = dir ? `?dir=${encodeURIComponent(dir)}` : '';
  const res = await fetch(`/api/fs${qs}`, {
    headers: { 'X-MD-Token': SESSION_TOKEN },
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to list directory (${res.status})`);
  }
  return data;
}

export async function newDraftOnServer() {
  const res = await fetch('/api/new', {
    method: 'POST',
    headers: { 'X-MD-Token': SESSION_TOKEN },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to create draft (${res.status})`);
  }
  return data;
}

export async function openFileOnServer(path, create = false) {
  const res = await fetch('/api/open', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MD-Token': SESSION_TOKEN,
    },
    body: JSON.stringify({ path, create }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to open file (${res.status})`);
  }
  return data;
}

export async function fetchDoc() {
  const res = await fetch('/api/doc', {
    headers: { 'X-MD-Token': SESSION_TOKEN },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Failed to load document (${res.status})`);
  }
  return res.json();
}

export async function uploadImage(blob, existingRelPath = '') {
  const mime = blob.type || 'image/png';
  const qs = existingRelPath ? `?path=${encodeURIComponent(existingRelPath)}` : '';
  const res = await fetch(`/api/asset${qs}`, {
    method: 'POST',
    headers: {
      'X-MD-Token': SESSION_TOKEN,
      'Content-Type': mime,
    },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Image upload failed (${res.status})`);
  }
  return data.path;
}

export async function saveDoc({ content, expectedMtimeMs, force = false, saveAs = '' }) {
  const payload = { content, force };
  if (typeof expectedMtimeMs === 'number') {
    payload.expectedMtimeMs = expectedMtimeMs;
  }
  if (saveAs) {
    payload.saveAs = saveAs;
  }
  const res = await fetch('/api/doc', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-MD-Token': SESSION_TOKEN,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function sendPing() {
  const res = await fetch('/api/ping', {
    method: 'POST',
    headers: { 'X-MD-Token': SESSION_TOKEN },
    cache: 'no-store',
  });
  return res.ok;
}

export function sendBye() {
  const url = `/api/bye?t=${encodeURIComponent(SESSION_TOKEN)}`;
  if (navigator.sendBeacon) {
    navigator.sendBeacon(url);
  } else {
    fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
  }
}

export function sendDebug(event, data = {}) {
  const line = `${event} ${JSON.stringify(data)}`;
  console.log('[md-dbg]', event, data);
  fetch('/api/debug', {
    method: 'POST',
    headers: { 'X-MD-Token': SESSION_TOKEN, 'Content-Type': 'text/plain; charset=utf-8' },
    body: line,
  }).catch(() => {});
}

export async function quitServer() {
  try {
    await fetch('/api/quit', {
      method: 'POST',
      headers: { 'X-MD-Token': SESSION_TOKEN },
    });
  } catch {
    // Server exits immediately upon handling /api/quit
  }
}

export function extractOutline(text) {
  const lines = text.split('\n');
  const items = [];
  let inFence = false;
  let offset = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (m) {
        items.push({
          level: m[1].length,
          text: m[2].trim(),
          line: i + 1,
          pos: offset,
        });
      }
    }
    offset += line.length + 1;
  }
  return items;
}

export function countText(text) {
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const nonCjk = text.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const latinWords = (nonCjk.match(/[A-Za-z0-9_'-]+/g) || []).length;
  const chars = text.replace(/\s+/g, '').length;
  return { words: cjk + latinWords, chars };
}
