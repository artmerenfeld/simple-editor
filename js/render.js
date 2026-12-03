// The single renderer used for the on-screen preview, printing and image export.
import { pageSize, pageMargin, resolveLayout, cellRects } from './layouts.js';
import { CAPTION_FONTS, NOTE_LINE_COUNT } from './store.js';

const ACCENT = '#2f6bff';
const MM_PER_PT = 25.4 / 72;
const PHOTO_LINE_SPACING = 1.5;

export function loadCaptionFont(name) {
  const family = CAPTION_FONTS[name];
  if (!document.fonts || !family) return Promise.resolve();
  return Promise.all([
    document.fonts.load(`16px ${family}`),
    document.fonts.load(`bold 16px ${family}`),
  ]).catch((err) => console.warn('Could not load caption font', err));
}

function captionAreas(state, page, margin) {
  const x = Math.max(3, margin);
  const w = page.w - 2 * x;
  let title = null;
  let notes = null;
  if (state.showTitle) {
    const size = state.titleSizePt * MM_PER_PT;
    title = { x, y: margin, w, h: size * 1.6 + 3, size };
  }
  if (state.showNotes) {
    const size = state.notesSizePt * MM_PER_PT;
    const lineHeight = Math.max(7, size * 1.35 + 1.75);
    const h = 3 + NOTE_LINE_COUNT * lineHeight;
    notes = { x, y: page.h - margin - h, w, h, size, lineHeight };
  }
  return { title, notes };
}

/** Page size, layout and cell rects for the current state. */
export function pageModel(state) {
  const page = pageSize(state.paper, state.orientation);
  const spec = resolveLayout(state.layoutId, state.photos.length, state.orientation);
  const { title, notes } = captionAreas(state, page, pageMargin(page, state.marginMm));
  const cells = cellRects(spec, page, state.gapMm, state.marginMm, {
    top: title?.h ?? 0,
    bottom: notes?.h ?? 0,
  });
  // Keep the caption size consistent across cells and leave room for every photo.
  const captionHeight = state.showPhotoCaptions
    ? Math.min(state.photoCaptionSizePt * MM_PER_PT * PHOTO_LINE_SPACING, ...cells.map((cell) => cell.h * 0.45))
    : 0;
  const rects = captionHeight ? cells.map((cell) => ({ ...cell, h: cell.h - captionHeight })) : cells;
  const perPage = cells.length;
  const pageCount = Math.max(1, Math.ceil(state.photos.length / perPage));
  return { page, spec, cells, rects, title, notes, captionHeight, perPage, pageCount };
}

/** Where a photo lands inside a cell rect (same units as the rect). */
export function placement(photo, rect) {
  const turned = photo.rotation === 90 || photo.rotation === 270;
  const iw = turned ? photo.h : photo.w;
  const ih = turned ? photo.w : photo.h;
  const base = photo.fit === 'fit'
    ? Math.min(rect.w / iw, rect.h / ih)
    : Math.max(rect.w / iw, rect.h / ih);
  const scale = base * photo.zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  // How far the photo may slide each way from centre before showing an edge.
  const ox = Math.max(0, (dw - rect.w) / 2);
  const oy = Math.max(0, (dh - rect.h) / 2);
  const cx = rect.x + rect.w / 2 + photo.panX * ox;
  const cy = rect.y + rect.h / 2 + photo.panY * oy;
  return { scale, ox, oy, cx, cy, dw, dh };
}

function roundedRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function drawPhoto(ctx, photo, source, rect, radius) {
  const { scale, cx, cy, dw, dh } = placement(photo, rect);
  // Clip to the visible part of the photo, so rounded corners also apply when
  // the whole photo is shown with blank space around it.
  const x0 = Math.max(rect.x, cx - dw / 2);
  const y0 = Math.max(rect.y, cy - dh / 2);
  const x1 = Math.min(rect.x + rect.w, cx + dw / 2);
  const y1 = Math.min(rect.y + rect.h, cy + dh / 2);
  roundedRect(ctx, x0, y0, x1 - x0, y1 - y0, radius);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate((photo.rotation * Math.PI) / 180);
  const w = photo.w * scale;
  const h = photo.h * scale;
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
}

function drawPlaceholder(ctx, rect, radius, dpr) {
  roundedRect(ctx, rect.x, rect.y, rect.w, rect.h, radius);
  ctx.fillStyle = 'rgba(128,128,128,0.14)';
  ctx.fill();
  const s = Math.min(rect.w, rect.h, 120 * dpr) * 0.18;
  ctx.strokeStyle = 'rgba(128,128,128,0.7)';
  ctx.lineWidth = Math.max(1.5 * dpr, s * 0.12);
  ctx.lineCap = 'round';
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  ctx.beginPath();
  ctx.moveTo(cx - s, cy);
  ctx.lineTo(cx + s, cy);
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx, cy + s);
  ctx.stroke();
}

function fittingLength(ctx, chars, width, suffix = '') {
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const text = chars.slice(0, mid).join('').trimEnd() + suffix;
    if (ctx.measureText(text).width <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function drawText(ctx, value, x, y, width) {
  const text = value.trim();
  if (!text) return;
  if (ctx.measureText(text).width <= width) {
    ctx.fillText(text, x, y);
    return;
  }

  const chars = Array.from(text);
  const count = fittingLength(ctx, chars, width, '…');
  ctx.fillText(chars.slice(0, count).join('').trimEnd() + '…', x, y, width);
}

function wrapNotes(ctx, value, width) {
  const paragraphs = value.trimEnd().split('\n');
  const lines = [];
  for (const [i, paragraph] of paragraphs.entries()) {
    let remaining = paragraph.trim();
    while (lines.length < NOTE_LINE_COUNT - 1 && ctx.measureText(remaining).width > width) {
      const chars = Array.from(remaining);
      const length = Math.max(1, fittingLength(ctx, chars, width));
      const prefix = chars.slice(0, length).join('');
      const wordBreak = /^\s/u.test(remaining.slice(prefix.length)) ? prefix.length : prefix.search(/\s+\S*$/u);
      const cut = wordBreak > 0 ? wordBreak : prefix.length;
      lines.push(remaining.slice(0, cut).trimEnd());
      remaining = remaining.slice(cut).trimStart();
    }
    if (lines.length === NOTE_LINE_COUNT - 1 && i < paragraphs.length - 1) remaining += ' …';
    lines.push(remaining);
    if (lines.length === NOTE_LINE_COUNT) break;
  }
  return lines;
}

function drawRule(ctx, x, y, width) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + width, y);
  ctx.stroke();
}

function drawSheetCaptions(ctx, state, { title, notes }, scale, font) {
  if (title) {
    ctx.font = `bold ${title.size * scale}px ${font}`;
    ctx.textAlign = 'center';
    const contentHeight = title.h - 3;
    if (state.titleText.trim()) {
      drawText(ctx, state.titleText, (title.x + title.w / 2) * scale,
        (title.y + contentHeight / 2) * scale, title.w * scale);
    } else {
      drawRule(ctx, title.x * scale, (title.y + contentHeight) * scale, title.w * scale);
    }
  }
  if (notes) {
    ctx.font = `${notes.size * scale}px ${font}`;
    ctx.textAlign = 'left';
    const width = (notes.w - 2) * scale;
    const lines = wrapNotes(ctx, state.notesText, width);
    for (let i = 0; i < NOTE_LINE_COUNT; i++) {
      const y = notes.y + 3 + (i + 1) * notes.lineHeight - 0.75;
      drawRule(ctx, notes.x * scale, y * scale, notes.w * scale);
      drawText(ctx, lines[i] ?? '', (notes.x + 1) * scale, (y - notes.size * 0.65) * scale, width);
    }
  }
}

/**
 * Draw one page onto ctx, scaled at pxPerMm.
 * Options:
 *   ui     – { selectedId, swapping, dpr } for the interactive preview; omit for output.
 *   images – Map of photo id → decoded image to draw instead of photo.img.
 */
export function drawPage(ctx, state, model, pageIndex, pxPerMm, { ui = null, images = null } = {}) {
  const { page, rects, perPage, captionHeight } = model;
  const radius = state.radiusMm * pxPerMm;

  ctx.save();
  ctx.fillStyle = state.bg;
  ctx.fillRect(0, 0, page.w * pxPerMm, page.h * pxPerMm);

  const font = CAPTION_FONTS[state.captionFont] || CAPTION_FONTS.Arial;
  ctx.fillStyle = state.bg === '#111111' ? '#f5f5f7' : '#1c1c1e';
  ctx.strokeStyle = '#888888';
  ctx.lineWidth = 0.22 * pxPerMm;
  ctx.textBaseline = 'middle';
  drawSheetCaptions(ctx, state, model, pxPerMm, font);

  if (captionHeight) {
    ctx.font = `${captionHeight * pxPerMm / PHOTO_LINE_SPACING}px ${font}`;
    ctx.textAlign = 'center';
  }

  rects.forEach((mm, i) => {
    const rect = { x: mm.x * pxPerMm, y: mm.y * pxPerMm, w: mm.w * pxPerMm, h: mm.h * pxPerMm };
    const photo = state.photos[pageIndex * perPage + i];
    const source = photo && ((images && images.get(photo.id)) || photo.img);

    ctx.save();
    if (source) drawPhoto(ctx, photo, source, rect, radius);
    else if (ui) drawPlaceholder(ctx, rect, radius, ui.dpr);
    ctx.restore();

    if (captionHeight && photo?.caption) {
      drawText(ctx, photo.caption, rect.x + rect.w / 2, rect.y + rect.h + captionHeight * pxPerMm / 2,
        rect.w - 2 * pxPerMm);
    }

    if (ui && photo && photo.id === ui.selectedId) {
      const lw = Math.min(3 * ui.dpr, rect.w / 2, rect.h / 2);
      ctx.save();
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = lw;
      if (ui.swapping) ctx.setLineDash([8 * ui.dpr, 6 * ui.dpr]);
      roundedRect(ctx, rect.x + lw / 2, rect.y + lw / 2, rect.w - lw, rect.h - lw, Math.max(0, radius - lw / 2));
      ctx.stroke();
      ctx.restore();
    }
  });
  ctx.restore();
}
