import { uploadImage } from './api.js';

const FONT_STACK = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const MAX_HISTORY = 50;
const EXPORT_PAD = 24;
const EXPORT_SCALE = 2;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

export function createSketchpad({ onInsert, onNotify }) {
  const backdrop = document.getElementById('draw-backdrop');
  const modal = backdrop.querySelector('.draw-modal');
  const wrap = document.getElementById('draw-canvas-wrap');
  const canvas = document.getElementById('draw-canvas');
  const textInput = document.getElementById('draw-text-input');
  const ctx = canvas.getContext('2d');
  const toolBtns = backdrop.querySelectorAll('[data-draw-tool]');
  const colorBtns = backdrop.querySelectorAll('[data-draw-color]');
  const widthBtns = backdrop.querySelectorAll('[data-draw-width]');
  const gridBtn = document.getElementById('draw-grid');
  const undoBtn = document.getElementById('draw-undo');
  const redoBtn = document.getElementById('draw-redo');
  const clearBtn = document.getElementById('draw-clear');
  const maxBtn = document.getElementById('draw-max');
  const zoomResetBtn = document.getElementById('draw-zoom-reset');
  const cancelBtn = document.getElementById('draw-cancel');
  const insertBtn = document.getElementById('draw-insert');

  let tool = 'pen'; // 'select' | 'pen' | 'line' | 'arrow' | 'rect' | 'circle' | 'text' | 'eraser' | 'pan'
  let color = '#18181B';
  let strokeWidth = 2;
  let showGrid = false;
  let maximized = false;
  let spaceHeld = false;
  let busy = false;

  // Infinite canvas vector model & camera
  let elements = [];
  let undoStack = [];
  let redoStack = [];
  let sketchClipboard = [];
  let previewEl = null;
  let cam = { x: 0, y: 0, zoom: 1 };
  let editingRelPath = ''; // non-empty when re-editing an existing .svg sketch

  // Selection & interaction state
  let selectedSet = new Set();
  let mode = null; // 'draw' | 'pan' | 'erase' | 'move' | 'resize' | 'marquee'
  let startWorld = null;
  let panStart = null;
  let textWorld = null;
  let eraseDirty = false;
  let eraseBefore = null;
  let moveLastWorld = null;
  let moveBefore = null;
  let moveDirty = false;
  let resizeInfo = null; // { idx, handle, origEl, origBounds }
  let resizeBefore = null;
  let resizeDirty = false;
  let marquee = null; // { x1, y1, x2, y2 }

  function cloneEl(el) {
    return el.type === 'pen' ? { ...el, points: el.points.map((p) => ({ ...p })) } : { ...el };
  }

  function cloneElements(list) {
    return list.map(cloneEl);
  }

  function pushUndo(snapshot = cloneElements(elements)) {
    undoStack.push(snapshot);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(cloneElements(elements));
    elements = undoStack.pop();
    selectedSet.clear();
    render();
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(cloneElements(elements));
    elements = redoStack.pop();
    selectedSet.clear();
    render();
  }

  function clearAll() {
    hideTextInput();
    if (!elements.length) return;
    pushUndo();
    elements = [];
    previewEl = null;
    selectedSet.clear();
    render();
  }

  function screenToWorld(sx, sy) {
    return { x: sx / cam.zoom + cam.x, y: sy / cam.zoom + cam.y };
  }

  function getScreenPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function resizeCanvas() {
    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    render();
  }

  function cssVar(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  function displayColor(canonical) {
    switch (canonical) {
      case '#18181B': return cssVar('--swatch-ink', canonical);
      case '#2F5D8A': return cssVar('--swatch-blue', canonical);
      case '#71717A': return cssVar('--swatch-gray', canonical);
      case '#B42318': return cssVar('--swatch-red', canonical);
      default: return canonical;
    }
  }

  function drawGrid(targetCtx, width, height) {
    const spacing = 24;
    const startX = Math.floor(cam.x / spacing) * spacing;
    const endX = cam.x + width / cam.zoom + spacing;
    const startY = Math.floor(cam.y / spacing) * spacing;
    const endY = cam.y + height / cam.zoom + spacing;
    const r = Math.max(0.8, 1.1 / cam.zoom);

    targetCtx.save();
    targetCtx.fillStyle = cssVar('--canvas-grid', 'rgba(24, 24, 27, 0.14)');
    for (let x = startX; x <= endX; x += spacing) {
      for (let y = startY; y <= endY; y += spacing) {
        targetCtx.beginPath();
        targetCtx.arc(x, y, r, 0, Math.PI * 2);
        targetCtx.fill();
      }
    }
    targetCtx.restore();
  }

  function drawElement(targetCtx, el, forExport = false) {
    const strokeCol = forExport ? el.color : displayColor(el.color);
    targetCtx.save();
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';
    targetCtx.strokeStyle = strokeCol;
    targetCtx.fillStyle = strokeCol;
    targetCtx.lineWidth = el.width || 2;

    if (el.type === 'pen') {
      const pts = el.points;
      if (!pts.length) {
        targetCtx.restore();
        return;
      }
      targetCtx.beginPath();
      targetCtx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) {
        targetCtx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
      } else {
        for (let i = 1; i < pts.length; i++) targetCtx.lineTo(pts[i].x, pts[i].y);
      }
      targetCtx.stroke();
    } else if (el.type === 'line') {
      targetCtx.beginPath();
      targetCtx.moveTo(el.x1, el.y1);
      targetCtx.lineTo(el.x2, el.y2);
      targetCtx.stroke();
    } else if (el.type === 'arrow') {
      targetCtx.beginPath();
      targetCtx.moveTo(el.x1, el.y1);
      targetCtx.lineTo(el.x2, el.y2);
      targetCtx.stroke();
      const angle = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
      const headLen = 9 + (el.width || 2) * 2;
      targetCtx.beginPath();
      targetCtx.moveTo(el.x2, el.y2);
      targetCtx.lineTo(
        el.x2 - headLen * Math.cos(angle - Math.PI / 6),
        el.y2 - headLen * Math.sin(angle - Math.PI / 6)
      );
      targetCtx.moveTo(el.x2, el.y2);
      targetCtx.lineTo(
        el.x2 - headLen * Math.cos(angle + Math.PI / 6),
        el.y2 - headLen * Math.sin(angle + Math.PI / 6)
      );
      targetCtx.stroke();
    } else if (el.type === 'rect') {
      targetCtx.strokeRect(el.x1, el.y1, el.x2 - el.x1, el.y2 - el.y1);
    } else if (el.type === 'circle') {
      const cx = (el.x1 + el.x2) / 2;
      const cy = (el.y1 + el.y2) / 2;
      const rx = Math.max(0.5, Math.abs(el.x2 - el.x1) / 2);
      const ry = Math.max(0.5, Math.abs(el.y2 - el.y1) / 2);
      targetCtx.beginPath();
      targetCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      targetCtx.stroke();
    } else if (el.type === 'text') {
      targetCtx.font = `500 ${el.size}px ${FONT_STACK}`;
      targetCtx.textBaseline = 'top';
      targetCtx.fillText(el.text, el.x, el.y);
    }

    targetCtx.restore();
  }

  function elementBounds(el) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const expand = (x, y, pad = 0) => {
      if (x - pad < minX) minX = x - pad;
      if (y - pad < minY) minY = y - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (y + pad > maxY) maxY = y + pad;
    };
    const p = (el.width || 2) + 4;
    if (el.type === 'pen') {
      for (const pt of el.points) expand(pt.x, pt.y, p);
    } else if (el.type === 'text') {
      ctx.save();
      ctx.font = `500 ${el.size}px ${FONT_STACK}`;
      const w = ctx.measureText(el.text).width;
      ctx.restore();
      expand(el.x, el.y, 4);
      expand(el.x + w, el.y + el.size * 1.25, 4);
    } else {
      const arrowPad = el.type === 'arrow' ? p + 12 : p;
      expand(el.x1, el.y1, arrowPad);
      expand(el.x2, el.y2, arrowPad);
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }

  function getHandles(el) {
    if (el.type === 'line' || el.type === 'arrow') {
      return [
        { id: 'p1', x: el.x1, y: el.y1 },
        { id: 'p2', x: el.x2, y: el.y2 },
      ];
    }
    const b = elementBounds(el);
    if (!b) return [];
    const pad = 4 / cam.zoom;
    return [
      { id: 'nw', x: b.minX - pad, y: b.minY - pad },
      { id: 'ne', x: b.maxX + pad, y: b.minY - pad },
      { id: 'sw', x: b.minX - pad, y: b.maxY + pad },
      { id: 'se', x: b.maxX + pad, y: b.maxY + pad },
    ];
  }

  function hitHandle(el, wx, wy) {
    const r = 8 / cam.zoom;
    for (const h of getHandles(el)) {
      if (Math.hypot(wx - h.x, wy - h.y) <= r) return h.id;
    }
    return null;
  }

  function drawSelectionOverlays(targetCtx) {
    if (!selectedSet.size) return;
    const accent = cssVar('--accent', '#2F5D8A');
    const canvasBg = cssVar('--canvas-bg', '#FFFFFF');
    targetCtx.save();
    targetCtx.strokeStyle = accent;
    targetCtx.lineWidth = 1.25 / cam.zoom;
    targetCtx.setLineDash([5 / cam.zoom, 4 / cam.zoom]);

    for (const idx of selectedSet) {
      const el = elements[idx];
      if (!el) continue;
      if (el.type === 'line' || el.type === 'arrow') {
        if (selectedSet.size === 1) continue;
      }
      const b = elementBounds(el);
      if (!b) continue;
      const pad = 4 / cam.zoom;
      targetCtx.strokeRect(
        b.minX - pad,
        b.minY - pad,
        b.maxX - b.minX + pad * 2,
        b.maxY - b.minY + pad * 2
      );
    }

    // Draw crisp resize handles for single selected element
    if (selectedSet.size === 1) {
      const onlyIdx = selectedSet.values().next().value;
      const el = elements[onlyIdx];
      if (el) {
        targetCtx.setLineDash([]);
        const hr = 4.5 / cam.zoom;
        for (const h of getHandles(el)) {
          targetCtx.fillStyle = canvasBg;
          targetCtx.strokeStyle = accent;
          targetCtx.lineWidth = 1.5 / cam.zoom;
          targetCtx.beginPath();
          targetCtx.arc(h.x, h.y, hr, 0, Math.PI * 2);
          targetCtx.fill();
          targetCtx.stroke();
        }
      }
    }
    targetCtx.restore();
  }

  function moveElement(el, dx, dy) {
    if (el.type === 'pen') {
      for (const pt of el.points) {
        pt.x += dx;
        pt.y += dy;
      }
    } else if (el.type === 'text') {
      el.x += dx;
      el.y += dy;
    } else {
      el.x1 += dx;
      el.y1 += dy;
      el.x2 += dx;
      el.y2 += dy;
    }
  }

  function applyResize(wp, isShift) {
    const { idx, handle, origEl, origBounds } = resizeInfo;
    const el = elements[idx];
    if (!el) return;

    if (el.type === 'line' || el.type === 'arrow') {
      if (handle === 'p1') {
        const c = constrainPoint(el.x2, el.y2, wp.x, wp.y, isShift, el.type);
        el.x1 = c.x;
        el.y1 = c.y;
      } else {
        const c = constrainPoint(el.x1, el.y1, wp.x, wp.y, isShift, el.type);
        el.x2 = c.x;
        el.y2 = c.y;
      }
      return;
    }

    const ox1 = origBounds.minX;
    const oy1 = origBounds.minY;
    const ox2 = origBounds.maxX;
    const oy2 = origBounds.maxY;
    const anchorX = handle.includes('w') ? ox2 : ox1;
    const anchorY = handle.includes('n') ? oy2 : oy1;
    const origW = Math.max(8, ox2 - ox1);
    const origH = Math.max(8, oy2 - oy1);

    let sx = (wp.x - anchorX) / (handle.includes('w') ? -origW : origW);
    let sy = (wp.y - anchorY) / (handle.includes('n') ? -origH : origH);
    sx = Math.max(0.15, Math.min(8, sx));
    sy = Math.max(0.15, Math.min(8, sy));

    if (isShift || el.type === 'text') {
      const s = Math.max(sx, sy);
      sx = s;
      sy = s;
    }

    const mapX = (x) => anchorX + (x - anchorX) * sx;
    const mapY = (y) => anchorY + (y - anchorY) * sy;

    if (el.type === 'pen') {
      el.points = origEl.points.map((pt) => ({ x: mapX(pt.x), y: mapY(pt.y) }));
    } else if (el.type === 'text') {
      el.x = mapX(origEl.x);
      el.y = mapY(origEl.y);
      el.size = Math.max(10, Math.min(96, origEl.size * sx));
    } else {
      el.x1 = mapX(origEl.x1);
      el.y1 = mapY(origEl.y1);
      el.x2 = mapX(origEl.x2);
      el.y2 = mapY(origEl.y2);
    }
  }

  function render() {
    const rect = wrap.getBoundingClientRect();
    const dpr = canvas.width / Math.max(1, rect.width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    ctx.save();
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    if (showGrid) drawGrid(ctx, rect.width, rect.height);
    for (const el of elements) drawElement(ctx, el);
    if (previewEl) drawElement(ctx, previewEl);
    drawSelectionOverlays(ctx);

    if (marquee) {
      ctx.save();
      ctx.fillStyle = cssVar('--accent-soft', 'rgba(47, 93, 138, 0.12)');
      ctx.strokeStyle = cssVar('--accent', '#2F5D8A');
      ctx.lineWidth = 1 / cam.zoom;
      ctx.setLineDash([4 / cam.zoom, 3 / cam.zoom]);
      const x = Math.min(marquee.x1, marquee.x2);
      const y = Math.min(marquee.y1, marquee.y2);
      const w = Math.abs(marquee.x2 - marquee.x1);
      const h = Math.abs(marquee.y2 - marquee.y1);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }

    ctx.restore();
    zoomResetBtn.textContent = `${Math.round(cam.zoom * 100)}%`;
  }

  function constrainPoint(x1, y1, x2, y2, isShift, kind) {
    if (!isShift) return { x: x2, y: y2 };
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (kind === 'line' || kind === 'arrow') {
      const len = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      return { x: x1 + Math.cos(angle) * len, y: y1 + Math.sin(angle) * len };
    }
    if (kind === 'rect' || kind === 'circle') {
      const size = Math.max(Math.abs(dx), Math.abs(dy));
      return { x: x1 + (dx >= 0 ? size : -size), y: y1 + (dy >= 0 ? size : -size) };
    }
    return { x: x2, y: y2 };
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitTest(el, wx, wy) {
    const tol = Math.max(8, (el.width || 2) * 2) / cam.zoom;
    if (el.type === 'pen') {
      for (let i = 0; i < el.points.length; i++) {
        const a = el.points[i];
        const b = el.points[i + 1] || a;
        if (distToSegment(wx, wy, a.x, a.y, b.x, b.y) <= tol) return true;
      }
      return false;
    }
    if (el.type === 'line' || el.type === 'arrow') {
      return distToSegment(wx, wy, el.x1, el.y1, el.x2, el.y2) <= tol;
    }
    if (el.type === 'rect') {
      const minX = Math.min(el.x1, el.x2);
      const maxX = Math.max(el.x1, el.x2);
      const minY = Math.min(el.y1, el.y2);
      const maxY = Math.max(el.y1, el.y2);
      return (
        distToSegment(wx, wy, minX, minY, maxX, minY) <= tol ||
        distToSegment(wx, wy, maxX, minY, maxX, maxY) <= tol ||
        distToSegment(wx, wy, maxX, maxY, minX, maxY) <= tol ||
        distToSegment(wx, wy, minX, maxY, minX, minY) <= tol
      );
    }
    if (el.type === 'circle') {
      const cx = (el.x1 + el.x2) / 2;
      const cy = (el.y1 + el.y2) / 2;
      const rx = Math.max(1, Math.abs(el.x2 - el.x1) / 2);
      const ry = Math.max(1, Math.abs(el.y2 - el.y1) / 2);
      const norm = Math.hypot((wx - cx) / rx, (wy - cy) / ry);
      return Math.abs(norm - 1) * Math.min(rx, ry) <= tol;
    }
    if (el.type === 'text') {
      ctx.save();
      ctx.font = `500 ${el.size}px ${FONT_STACK}`;
      const w = ctx.measureText(el.text).width;
      ctx.restore();
      return wx >= el.x - tol && wx <= el.x + w + tol && wy >= el.y - tol && wy <= el.y + el.size + tol;
    }
    return false;
  }

  function eraseAt(wx, wy) {
    const beforeLen = elements.length;
    elements = elements.filter((el) => !hitTest(el, wx, wy));
    if (elements.length !== beforeLen) {
      eraseDirty = true;
      selectedSet.clear();
      render();
    }
  }

  function duplicateSelection(sourceList = null) {
    const clones = sourceList
      ? cloneElements(sourceList)
      : Array.from(selectedSet)
          .sort((a, b) => a - b)
          .map((i) => elements[i])
          .filter(Boolean)
          .map(cloneEl);
    if (!clones.length) return;
    pushUndo();
    const nextSel = new Set();
    const offset = 18 / cam.zoom;
    for (const c of clones) {
      moveElement(c, offset, offset);
      nextSel.add(elements.length);
      elements.push(c);
    }
    selectedSet = nextSel;
    tool = 'select';
    syncToolbar();
    render();
  }

  function deleteSelection() {
    if (!selectedSet.size) return;
    pushUndo();
    elements = elements.filter((_, idx) => !selectedSet.has(idx));
    selectedSet.clear();
    render();
  }

  function textFontSize() {
    return strokeWidth >= 4 ? 22 : 16;
  }

  function hideTextInput() {
    textInput.hidden = true;
    textInput.value = '';
    textWorld = null;
  }

  function commitTextInput() {
    if (!textWorld || textInput.hidden) return;
    const value = textInput.value.trim();
    const pos = textWorld;
    hideTextInput();
    if (!value) return;
    pushUndo();
    elements.push({ type: 'text', x: pos.x, y: pos.y, text: value, color, size: textFontSize() });
    render();
  }

  function openTextInput(e) {
    commitTextInput();
    const sp = getScreenPoint(e);
    textWorld = screenToWorld(sp.x, sp.y);
    const rect = wrap.getBoundingClientRect();
    textInput.style.left = `${Math.max(4, Math.min(rect.width - 90, sp.x))}px`;
    textInput.style.top = `${Math.max(4, Math.min(rect.height - 28, sp.y))}px`;
    textInput.style.color = displayColor(color);
    textInput.style.fontSize = `${Math.max(11, textFontSize() * cam.zoom)}px`;
    textInput.value = '';
    textInput.hidden = false;
    setTimeout(() => textInput.focus(), 0);
  }

  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      commitTextInput();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hideTextInput();
    }
  });
  textInput.addEventListener('blur', commitTextInput);

  function syncToolbar() {
    toolBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.drawTool === tool));
    colorBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.drawColor === color));
    widthBtns.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.drawWidth) === strokeWidth));
    gridBtn.classList.toggle('is-active', showGrid);
    modal.classList.toggle('is-maximized', maximized);
    maxBtn.textContent = maximized ? 'Restore' : 'Max';
    if (spaceHeld || tool === 'pan') canvas.style.cursor = 'grab';
    else if (tool === 'select') canvas.style.cursor = 'default';
    else if (tool === 'text') canvas.style.cursor = 'text';
    else if (tool === 'eraser') canvas.style.cursor = 'cell';
    else canvas.style.cursor = 'crosshair';
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (busy) return;
    const sp = getScreenPoint(e);
    const wp = screenToWorld(sp.x, sp.y);

    if (e.button === 1 || spaceHeld || tool === 'pan') {
      e.preventDefault();
      commitTextInput();
      canvas.setPointerCapture(e.pointerId);
      mode = 'pan';
      panStart = { sx: sp.x, sy: sp.y, cx: cam.x, cy: cam.y };
      canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button !== 0) return;

    if (tool === 'select') {
      e.preventDefault();
      commitTextInput();

      // 1. Check resize handles on single selected element
      if (selectedSet.size === 1) {
        const onlyIdx = selectedSet.values().next().value;
        const onlyEl = elements[onlyIdx];
        if (onlyEl) {
          const handle = hitHandle(onlyEl, wp.x, wp.y);
          if (handle) {
            const origBounds = elementBounds(onlyEl);
            if (origBounds) {
              canvas.setPointerCapture(e.pointerId);
              mode = 'resize';
              resizeInfo = { idx: onlyIdx, handle, origEl: cloneEl(onlyEl), origBounds };
              resizeBefore = cloneElements(elements);
              resizeDirty = false;
              return;
            }
          }
        }
      }

      // 2. Hit test elements top-to-bottom
      let hit = -1;
      for (let i = elements.length - 1; i >= 0; i--) {
        if (hitTest(elements[i], wp.x, wp.y)) {
          hit = i;
          break;
        }
      }

      if (hit >= 0) {
        if (e.shiftKey) {
          if (selectedSet.has(hit)) selectedSet.delete(hit);
          else selectedSet.add(hit);
          render();
          return;
        }
        if (!selectedSet.has(hit)) {
          selectedSet = new Set([hit]);
        }
        canvas.setPointerCapture(e.pointerId);
        mode = 'move';
        moveLastWorld = wp;
        moveBefore = cloneElements(elements);
        moveDirty = false;
        canvas.style.cursor = 'move';
        render();
        return;
      }

      // 3. Empty space -> marquee box selection
      if (!e.shiftKey) selectedSet.clear();
      canvas.setPointerCapture(e.pointerId);
      mode = 'marquee';
      marquee = { x1: wp.x, y1: wp.y, x2: wp.x, y2: wp.y };
      render();
      return;
    }

    if (tool === 'text') {
      e.preventDefault();
      openTextInput(e);
      return;
    }

    commitTextInput();
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);

    if (tool === 'eraser') {
      mode = 'erase';
      eraseDirty = false;
      eraseBefore = cloneElements(elements);
      eraseAt(wp.x, wp.y);
      return;
    }

    mode = 'draw';
    startWorld = wp;
    if (tool === 'pen') {
      previewEl = { type: 'pen', points: [wp], color, width: strokeWidth };
    } else {
      previewEl = { type: tool, x1: wp.x, y1: wp.y, x2: wp.x, y2: wp.y, color, width: strokeWidth };
    }
    render();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!mode) return;
    e.preventDefault();
    const sp = getScreenPoint(e);

    if (mode === 'pan' && panStart) {
      cam.x = panStart.cx - (sp.x - panStart.sx) / cam.zoom;
      cam.y = panStart.cy - (sp.y - panStart.sy) / cam.zoom;
      render();
      return;
    }

    const wp = screenToWorld(sp.x, sp.y);

    if (mode === 'resize' && resizeInfo) {
      applyResize(wp, e.shiftKey);
      resizeDirty = true;
      render();
      return;
    }

    if (mode === 'move' && moveLastWorld) {
      const dx = wp.x - moveLastWorld.x;
      const dy = wp.y - moveLastWorld.y;
      if (dx !== 0 || dy !== 0) {
        for (const idx of selectedSet) {
          if (elements[idx]) moveElement(elements[idx], dx, dy);
        }
        moveLastWorld = wp;
        moveDirty = true;
        render();
      }
      return;
    }

    if (mode === 'marquee' && marquee) {
      marquee.x2 = wp.x;
      marquee.y2 = wp.y;
      render();
      return;
    }

    if (mode === 'erase') {
      eraseAt(wp.x, wp.y);
      return;
    }

    if (mode === 'draw' && previewEl) {
      if (previewEl.type === 'pen') {
        previewEl.points.push(wp);
      } else {
        const c = constrainPoint(startWorld.x, startWorld.y, wp.x, wp.y, e.shiftKey, previewEl.type);
        previewEl.x2 = c.x;
        previewEl.y2 = c.y;
      }
      render();
    }
  });

  function finishPointer() {
    if (!mode) return;
    if (mode === 'draw' && previewEl) {
      pushUndo();
      elements.push(previewEl);
      previewEl = null;
      render();
    } else if (mode === 'erase' && eraseDirty && eraseBefore) {
      pushUndo(eraseBefore);
    } else if (mode === 'move' && moveDirty && moveBefore) {
      pushUndo(moveBefore);
    } else if (mode === 'resize' && resizeDirty && resizeBefore) {
      pushUndo(resizeBefore);
    } else if (mode === 'marquee' && marquee) {
      const mx1 = Math.min(marquee.x1, marquee.x2);
      const my1 = Math.min(marquee.y1, marquee.y2);
      const mx2 = Math.max(marquee.x1, marquee.x2);
      const my2 = Math.max(marquee.y1, marquee.y2);
      if (mx2 - mx1 > 3 || my2 - my1 > 3) {
        elements.forEach((el, idx) => {
          const b = elementBounds(el);
          if (b && b.minX <= mx2 && b.maxX >= mx1 && b.minY <= my2 && b.maxY >= my1) {
            selectedSet.add(idx);
          }
        });
      }
      marquee = null;
      render();
    }
    mode = null;
    startWorld = null;
    panStart = null;
    eraseBefore = null;
    eraseDirty = false;
    moveLastWorld = null;
    moveBefore = null;
    moveDirty = false;
    resizeInfo = null;
    resizeBefore = null;
    resizeDirty = false;
    syncToolbar();
  }

  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', finishPointer);

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      commitTextInput();
      const sp = getScreenPoint(e);
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom * factor));
        const worldBefore = screenToWorld(sp.x, sp.y);
        cam.zoom = nextZoom;
        cam.x = worldBefore.x - sp.x / cam.zoom;
        cam.y = worldBefore.y - sp.y / cam.zoom;
      } else {
        cam.x += e.deltaX / cam.zoom;
        cam.y += e.deltaY / cam.zoom;
      }
      render();
    },
    { passive: false }
  );

  function computeBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of elements) {
      const b = elementBounds(el);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
  }

  function escapeXml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function elementToSvg(el) {
    const col = escapeXml(el.color || '#18181B');
    const w = Number(el.width || 2).toFixed(2);
    if (el.type === 'pen') {
      if (!el.points.length) return '';
      if (el.points.length === 1) {
        const p = el.points[0];
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${((el.width || 2) / 2).toFixed(1)}" fill="${col}"/>`;
      }
      const d = el.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(' ');
      return `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (el.type === 'line') {
      return `<line x1="${el.x1.toFixed(1)}" y1="${el.y1.toFixed(1)}" x2="${el.x2.toFixed(1)}" y2="${el.y2.toFixed(1)}" stroke="${col}" stroke-width="${w}" stroke-linecap="round"/>`;
    }
    if (el.type === 'arrow') {
      const angle = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
      const headLen = 9 + (el.width || 2) * 2;
      const hx1 = el.x2 - headLen * Math.cos(angle - Math.PI / 6);
      const hy1 = el.y2 - headLen * Math.sin(angle - Math.PI / 6);
      const hx2 = el.x2 - headLen * Math.cos(angle + Math.PI / 6);
      const hy2 = el.y2 - headLen * Math.sin(angle + Math.PI / 6);
      return `<g fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"><line x1="${el.x1.toFixed(1)}" y1="${el.y1.toFixed(1)}" x2="${el.x2.toFixed(1)}" y2="${el.y2.toFixed(1)}"/><polyline points="${hx1.toFixed(1)},${hy1.toFixed(1)} ${el.x2.toFixed(1)},${el.y2.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}"/></g>`;
    }
    if (el.type === 'rect') {
      const x = Math.min(el.x1, el.x2);
      const y = Math.min(el.y1, el.y2);
      const rw = Math.abs(el.x2 - el.x1);
      const rh = Math.abs(el.y2 - el.y1);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linejoin="round"/>`;
    }
    if (el.type === 'circle') {
      const cx = (el.x1 + el.x2) / 2;
      const cy = (el.y1 + el.y2) / 2;
      const rx = Math.max(0.5, Math.abs(el.x2 - el.x1) / 2);
      const ry = Math.max(0.5, Math.abs(el.y2 - el.y1) / 2);
      return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${w}"/>`;
    }
    if (el.type === 'text') {
      const size = Number(el.size || 16).toFixed(1);
      return `<text x="${el.x.toFixed(1)}" y="${el.y.toFixed(1)}" fill="${col}" font-family="${escapeXml(FONT_STACK)}" font-size="${size}" font-weight="500" dominant-baseline="text-before-edge">${escapeXml(el.text)}</text>`;
    }
    return '';
  }

  function buildSvgString(bounds) {
    const vx = (bounds.minX - EXPORT_PAD).toFixed(1);
    const vy = (bounds.minY - EXPORT_PAD).toFixed(1);
    const vw = Math.max(120, bounds.width + EXPORT_PAD * 2).toFixed(1);
    const vh = Math.max(80, bounds.height + EXPORT_PAD * 2).toFixed(1);
    const body = elements.map(elementToSvg).filter(Boolean).join('\n  ');
    const metaJson = escapeXml(JSON.stringify({ v: 1, elements }));
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">
  <metadata id="md-sketch-data">${metaJson}</metadata>
  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#FFFFFF"/>
  ${body}
</svg>
`;
  }

  async function submit() {
    if (busy) return;
    commitTextInput();
    if (!elements.length) {
      close();
      return;
    }
    const bounds = computeBounds();
    if (!bounds) {
      close();
      return;
    }
    busy = true;
    insertBtn.disabled = true;
    insertBtn.textContent = 'Saving…';
    try {
      const svgText = buildSvgString(bounds);
      const blob = new Blob([svgText], { type: 'image/svg+xml' });
      const wasEditing = Boolean(editingRelPath);
      const relPath = await uploadImage(blob, editingRelPath);
      close();
      onInsert?.(`![sketch](${relPath})`, { updated: wasEditing, relPath });
    } catch (err) {
      onNotify?.(err.message || 'Failed to save sketch');
    } finally {
      busy = false;
      insertBtn.disabled = false;
      insertBtn.textContent = 'Insert';
    }
  }

  toolBtns.forEach((b) =>
    b.addEventListener('click', () => {
      commitTextInput();
      tool = b.dataset.drawTool;
      if (tool !== 'select') selectedSet.clear();
      syncToolbar();
      render();
    })
  );
  colorBtns.forEach((b) =>
    b.addEventListener('click', () => {
      color = b.dataset.drawColor;
      if (selectedSet.size) {
        pushUndo();
        for (const idx of selectedSet) {
          if (elements[idx]) elements[idx].color = color;
        }
        render();
      } else if (tool === 'eraser' || tool === 'pan') {
        tool = 'pen';
      }
      syncToolbar();
    })
  );
  widthBtns.forEach((b) =>
    b.addEventListener('click', () => {
      strokeWidth = Number(b.dataset.drawWidth) || 2;
      if (selectedSet.size) {
        pushUndo();
        for (const idx of selectedSet) {
          const el = elements[idx];
          if (!el) continue;
          if (el.type === 'text') el.size = textFontSize();
          else el.width = strokeWidth;
        }
        render();
      }
      syncToolbar();
    })
  );

  gridBtn.addEventListener('click', () => {
    showGrid = !showGrid;
    syncToolbar();
    render();
  });
  maxBtn.addEventListener('click', () => {
    maximized = !maximized;
    syncToolbar();
    requestAnimationFrame(resizeCanvas);
  });
  zoomResetBtn.addEventListener('click', () => {
    cam = { x: 0, y: 0, zoom: 1 };
    render();
  });
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  clearBtn.addEventListener('click', clearAll);
  cancelBtn.addEventListener('click', close);
  insertBtn.addEventListener('click', submit);

  const resizeObserver = new ResizeObserver(() => {
    if (isOpen()) resizeCanvas();
  });
  resizeObserver.observe(wrap);

  function centerOnElements() {
    const b = computeBounds();
    const rect = wrap.getBoundingClientRect();
    if (!b || rect.width <= 0 || rect.height <= 0) {
      cam = { x: 0, y: 0, zoom: 1 };
      return;
    }
    const fitX = (rect.width - 64) / Math.max(1, b.width);
    const fitY = (rect.height - 64) / Math.max(1, b.height);
    cam.zoom = Math.max(MIN_ZOOM, Math.min(1, Math.min(fitX, fitY)));
    cam.x = (b.minX + b.maxX) / 2 - rect.width / (2 * cam.zoom);
    cam.y = (b.minY + b.maxY) / 2 - rect.height / (2 * cam.zoom);
  }

  function open(initial = null) {
    document.activeElement?.blur?.();
    backdrop.hidden = false;
    editingRelPath = initial?.relPath || '';
    elements = initial?.elements ? cloneElements(initial.elements) : [];
    undoStack = [];
    redoStack = [];
    previewEl = null;
    selectedSet.clear();
    marquee = null;
    cam = { x: 0, y: 0, zoom: 1 };
    insertBtn.textContent = editingRelPath ? 'Save' : 'Insert';
    hideTextInput();
    syncToolbar();
    requestAnimationFrame(() => {
      resizeCanvas();
      if (elements.length) {
        centerOnElements();
        render();
      }
    });
  }

  function close() {
    hideTextInput();
    spaceHeld = false;
    marquee = null;
    editingRelPath = '';
    insertBtn.textContent = 'Insert';
    backdrop.hidden = true;
  }

  function isOpen() {
    return !backdrop.hidden;
  }

  window.addEventListener(
    'keydown',
    (e) => {
      if (!isOpen()) return;
      if (!textInput.hidden && e.target === textInput) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        if (!spaceHeld) {
          spaceHeld = true;
          syncToolbar();
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSet.size) {
        e.preventDefault();
        e.stopPropagation();
        deleteSelection();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (selectedSet.size) {
          selectedSet.clear();
          render();
        } else {
          close();
        }
      } else if (mod && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        submit();
      } else if (mod && ((e.shiftKey && key === 'z') || key === 'y')) {
        e.preventDefault();
        e.stopPropagation();
        redo();
      } else if (mod && key === 'z') {
        e.preventDefault();
        e.stopPropagation();
        undo();
      } else if (mod && key === 'a') {
        e.preventDefault();
        e.stopPropagation();
        selectedSet = new Set(elements.map((_, i) => i));
        tool = 'select';
        syncToolbar();
        render();
      } else if (mod && key === 'd' && selectedSet.size) {
        e.preventDefault();
        e.stopPropagation();
        duplicateSelection();
      } else if (mod && key === 'c' && selectedSet.size) {
        e.preventDefault();
        e.stopPropagation();
        sketchClipboard = Array.from(selectedSet)
          .sort((a, b) => a - b)
          .map((i) => elements[i])
          .filter(Boolean)
          .map(cloneEl);
        onNotify?.(`Copied ${sketchClipboard.length} item${sketchClipboard.length > 1 ? 's' : ''}`, 1200);
      } else if (mod && key === 'v' && sketchClipboard.length) {
        e.preventDefault();
        e.stopPropagation();
        duplicateSelection(sketchClipboard);
      } else {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && spaceHeld) {
      spaceHeld = false;
      syncToolbar();
    }
  });

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });

  return { open, close, isOpen };
}
