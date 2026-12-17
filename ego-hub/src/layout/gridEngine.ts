import { clamp } from '../motion/spring.ts';
import type { DesktopItem, FolderSize, GridDensity, TileSize } from '../types/hub';

export interface GridMetrics {
  cols: number;
  iconSize: number;
  gapX: number;
  gapY: number;
  cellW: number;
  cellH: number;
  pitchX: number;
  pitchY: number;
  iconOffsetX: number;
  labelHeight: number;
  gridWidth: number;
  cornerRadius: number;
}

export interface PackedRect {
  id: string;
  col: number;
  row: number;
  spanW: 1 | 2;
  spanH: 1 | 2;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export function parseSpan(size: TileSize | FolderSize): { spanW: 1 | 2; spanH: 1 | 2 } {
  switch (size) {
    case '2x1':
      return { spanW: 2, spanH: 1 };
    case '1x2':
      return { spanW: 1, spanH: 2 };
    case '2x2':
      return { spanW: 2, spanH: 2 };
    case '1x1':
    default:
      return { spanW: 1, spanH: 1 };
  }
}

export function computeGridMetrics(
  containerWidth: number,
  iconSize: number,
  density: GridDensity,
  showLabels: boolean,
): GridMetrics {
  const safeIcon = clamp(Math.round(iconSize), 52, 108);
  const densityFactor = density === 'compact' ? 0.72 : density === 'airy' ? 1.32 : 1;

  // Direct visual edge-to-edge horizontal gap between adjacent icons (at 72px: compact 19px, balanced 26px, airy 34px)
  const gapX = Math.round(clamp(safeIcon * 0.36 * densityFactor, 12, 48));
  const labelHeight = showLabels ? 20 : 0;
  const gapY = showLabels
    ? Math.round(clamp(safeIcon * 0.22 * densityFactor, 8, 34))
    : gapX;

  const cellW = safeIcon;
  const cellH = safeIcon + labelHeight;
  const pitchX = cellW + gapX;
  const pitchY = cellH + gapY;

  const available = Math.max(320, containerWidth - 32);
  const maxColsByWidth = Math.floor((available + gapX) / pitchX);
  const cols = clamp(maxColsByWidth, 4, 8);

  const gridWidth = cols * cellW + (cols - 1) * gapX;
  const iconOffsetX = 0;
  const cornerRadius = Math.round(safeIcon * 0.235);

  return {
    cols,
    iconSize: safeIcon,
    gapX,
    gapY,
    cellW,
    cellH,
    pitchX,
    pitchY,
    iconOffsetX,
    labelHeight,
    gridWidth,
    cornerRadius,
  };
}

export function getSpanPixelBox(
  spanW: 1 | 2,
  spanH: 1 | 2,
  metrics: GridMetrics,
): { width: number; height: number } {
  return {
    width: (spanW - 1) * metrics.pitchX + metrics.iconSize,
    height: (spanH - 1) * metrics.pitchY + metrics.iconSize,
  };
}

export function packPageItems(
  items: DesktopItem[],
  metrics: GridMetrics,
): {
  rects: Map<string, PackedRect>;
  totalHeight: number;
  rows: number;
} {
  let maskRows = new Uint8Array(32);
  const rects = new Map<string, PackedRect>();

  const ensureRows = (neededRows: number) => {
    if (neededRows <= maskRows.length) return;
    let nextLen = maskRows.length * 2;
    while (nextLen < neededRows) nextLen *= 2;
    const grown = new Uint8Array(nextLen);
    grown.set(maskRows);
    maskRows = grown;
  };

  let maxRowUsed = 0;

  for (const item of items) {
    const rawSpan = parseSpan(item.size);
    const spanW = Math.min(rawSpan.spanW, metrics.cols) as 1 | 2;
    const spanH = rawSpan.spanH;
    const spanBitWidthMask = (1 << spanW) - 1;

    let placed = false;
    let r = 0;
    while (!placed) {
      ensureRows(r + spanH);
      for (let c = 0; c <= metrics.cols - spanW; c += 1) {
        const colMask = spanBitWidthMask << c;
        let blocked = false;
        for (let rr = r; rr < r + spanH; rr += 1) {
          if ((maskRows[rr] & colMask) !== 0) {
            blocked = true;
            break;
          }
        }
        if (!blocked) {
          for (let rr = r; rr < r + spanH; rr += 1) {
            maskRows[rr] |= colMask;
          }
          const x = c * metrics.pitchX + metrics.iconOffsetX;
          const y = r * metrics.pitchY;
          const { width, height } = getSpanPixelBox(spanW, spanH, metrics);
          rects.set(item.id, {
            id: item.id,
            col: c,
            row: r,
            spanW,
            spanH,
            x,
            y,
            width,
            height,
            centerX: x + width / 2,
            centerY: y + height / 2,
          });
          maxRowUsed = Math.max(maxRowUsed, r + spanH);
          placed = true;
          break;
        }
      }
      r += 1;
    }
  }

  const rows = Math.max(1, maxRowUsed);
  const totalHeight = rows * metrics.cellH + Math.max(0, rows - 1) * metrics.gapY;
  return { rects, totalHeight, rows };
}

export function computeResizeTargetSize(
  itemType: 'site' | 'folder',
  draggedW: number,
  draggedH: number,
  metrics: GridMetrics,
): TileSize {
  const progressX = (draggedW - metrics.iconSize) / Math.max(1, metrics.pitchX);
  const progressY = (draggedH - metrics.iconSize) / Math.max(1, metrics.pitchY);

  if (itemType === 'folder') {
    const combined = (progressX + progressY) * 0.5;
    return combined > 0.42 || (progressX > 0.42 && progressY > 0.24) ? '2x2' : '1x1';
  }

  const twoCols = progressX > 0.42;
  const twoRows = progressY > 0.42;
  if (twoCols && twoRows) return '2x2';
  if (twoCols) return '2x1';
  if (twoRows) return '1x2';
  return '1x1';
}

export type DesktopDropIntent =
  | { kind: 'merge'; targetId: string }
  | { kind: 'reorder'; targetIndex: number };

export function findDesktopDropIntent(
  relX: number,
  relY: number,
  draggedItem: DesktopItem,
  items: DesktopItem[],
  rects: Map<string, PackedRect>,
): DesktopDropIntent {
  // Check inner 68% core for folder creation/merge (only sites can merge into sites or folders).
  if (draggedItem.type === 'site') {
    for (const candidate of items) {
      if (candidate.id === draggedItem.id) continue;
      const rect = rects.get(candidate.id);
      if (!rect) continue;
      const coreHalfW = Math.min(rect.width, rect.height) * 0.36;
      const coreHalfH = Math.min(rect.width, rect.height) * 0.36;
      if (
        Math.abs(relX - rect.centerX) <= coreHalfW &&
        Math.abs(relY - rect.centerY) <= coreHalfH
      ) {
        return { kind: 'merge', targetId: candidate.id };
      }
    }
  }

  if (items.length === 0) {
    return { kind: 'reorder', targetIndex: 0 };
  }

  let bestIndex = items.length - 1;
  let bestDist = Number.POSITIVE_INFINITY;

  items.forEach((item, idx) => {
    const rect = rects.get(item.id);
    if (!rect) return;
    const dx = relX - rect.centerX;
    const dy = relY - rect.centerY;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = idx;
    }
  });

  // Check if pointer is clearly past the last item on the right or below.
  const lastItem = items[items.length - 1];
  const lastRect = lastItem ? rects.get(lastItem.id) : undefined;
  if (lastRect) {
    const pastLastRow = relY > lastRect.y + lastRect.height + 14;
    const sameLastRowRight =
      relY >= lastRect.y - 10 &&
      relY <= lastRect.y + lastRect.height + 16 &&
      relX > lastRect.x + lastRect.width + 18;
    if (pastLastRow || sameLastRowRight) {
      bestIndex = items.length - 1;
    }
  }

  return { kind: 'reorder', targetIndex: bestIndex };
}
