import {
  computeGridMetrics,
  packPageItems,
  type GridMetrics,
  type PackedRect,
} from '../layout/gridEngine.ts';
import { WheelMomentumGuard } from '../motion/spring.ts';
import type { DesktopItem, FolderItem, HubSettings, PageData, SiteItem } from '../types/hub.ts';
import { createIcon } from '../utils/icons.ts';
import type { ActiveDragView, DragSource, ResizePreviewState } from './interaction.ts';
import { SpringLayoutController, type SpringLayoutTarget } from './springLayout.ts';
import { createTileSurface, type TileSurfaceHandle } from './tileFactory.ts';

const SIZE_LABEL_MAP: Record<string, string> = {
  '1x1': '1 × 1',
  '2x1': '2 × 1',
  '1x2': '1 × 2',
  '2x2': '2 × 2',
};

interface DesktopTileSlot {
  wrapperEl: HTMLDivElement;
  wiggleEl: HTMLDivElement;
  surface: TileSurfaceHandle;
  badgeEl: HTMLSpanElement | null;
  item: DesktopItem;
  rect: PackedRect;
}

export interface DesktopGridCallbacks {
  onMetricsChange(metrics: GridMetrics): void;
  onSelectPage(pageIndex: number): void;
  onAddPage(): void;
  onFlipPage(dir: -1 | 1, allowCreatePage?: boolean): void;
  onExitEditMode(): void;
  onStartTilePointerDown(ev: PointerEvent, item: DesktopItem, source: DragSource): void;
  onStartResizePointerDown(ev: PointerEvent, item: DesktopItem, rect: PackedRect): void;
  onContextMenuTile(ev: MouseEvent, item: DesktopItem): void;
  onContextMenuDesktop(ev: MouseEvent): void;
  onDeleteItem(item: DesktopItem): void;
  onOpenSite(site: SiteItem, metaKey: boolean): void;
  onOpenFolder(folder: FolderItem, originRect: DOMRect): void;
}

export interface DesktopGridController {
  el: HTMLElement;
  gridEl: HTMLDivElement;
  getMetrics(): GridMetrics;
  render(opts: {
    pages: PageData[];
    currentPage: number;
    settings: HubSettings;
    editMode: boolean;
    dragView: ActiveDragView | null;
    resizePreview: ResizePreviewState | null;
  }): void;
  patchResizePreview(resizePreview: ResizePreviewState | null): void;
  destroy(): void;
}

export function createDesktopGrid(callbacks: DesktopGridCallbacks): DesktopGridController {
  const mainEl = document.createElement('main');
  mainEl.className = 'desktop-viewport';

  const scrollAreaEl = document.createElement('div');
  scrollAreaEl.className = 'desktop-scroll-area';

  const gridEl = document.createElement('div');
  gridEl.className = 'desktop-grid-canvas';
  gridEl.dataset.testid = 'desktop-grid';
  scrollAreaEl.appendChild(gridEl);

  const resizeGhostEl = document.createElement('div');
  resizeGhostEl.className = 'resize-ghost-footprint';
  resizeGhostEl.dataset.testid = 'resize-ghost';

  // Edge drop hints
  const leftEdgeHintEl = document.createElement('div');
  leftEdgeHintEl.className = 'edge-drop-hint is-left';
  const leftPill = document.createElement('div');
  leftPill.className = 'edge-drop-pill';
  leftPill.appendChild(createIcon('chevron-left', { size: 18 }));
  leftEdgeHintEl.appendChild(leftPill);

  const rightEdgeHintEl = document.createElement('div');
  rightEdgeHintEl.className = 'edge-drop-hint is-right';
  const rightPill = document.createElement('div');
  rightPill.className = 'edge-drop-pill';
  rightPill.appendChild(createIcon('chevron-right', { size: 18 }));
  rightEdgeHintEl.appendChild(rightPill);

  const pageDotsBarEl = document.createElement('div');
  pageDotsBarEl.className = 'page-dots-bar';

  mainEl.append(scrollAreaEl, leftEdgeHintEl, rightEdgeHintEl);

  const springs = new SpringLayoutController();
  const tilePool = new Map<string, DesktopTileSlot>();
  const wheelGuard = new WheelMomentumGuard(75, 520);

  let containerWidth = typeof window !== 'undefined' ? Math.min(window.innerWidth - 48, 1280) : 1120;
  let lastMetrics: GridMetrics = computeGridMetrics(containerWidth, 72, 'balanced', true);
  let lastRenderedPageId = '';
  let hasPaintedInitial = false;
  let pendingFirstMeasureSnap = true;
  let lastPages: PageData[] = [];
  let lastCurrentPage = 0;
  let lastSettings: HubSettings | null = null;
  let lastEditMode = false;
  let lastDragView: ActiveDragView | null = null;
  let lastResizePreview: ResizePreviewState | null = null;
  let lastPackedRects: Map<string, PackedRect> = new Map();
  let lastDotsSig = '';

  const renderState = () => {
    if (!lastSettings || lastPages.length === 0) return;

    const metrics = computeGridMetrics(
      containerWidth,
      lastSettings.iconSize,
      lastSettings.gridDensity,
      lastSettings.showLabels,
    );
    lastMetrics = metrics;
    callbacks.onMetricsChange(metrics);

    mainEl.className = lastEditMode ? 'desktop-viewport is-edit-mode' : 'desktop-viewport';

    const activePage = lastPages[lastCurrentPage] ?? lastPages[0];
    const pageId = activePage?.id ?? 'page_0';
    const pageSwitched = Boolean(lastRenderedPageId && lastRenderedPageId !== pageId);
    lastRenderedPageId = pageId;

    const displayItems =
      lastDragView && lastDragView.previewOrder && lastDragView.source !== 'folder'
        ? lastDragView.previewOrder
        : activePage?.items ?? [];

    const packed = packPageItems(displayItems, metrics);
    lastPackedRects = packed.rects;

    gridEl.style.width = `${metrics.gridWidth}px`;
    gridEl.style.height = `${Math.max(packed.totalHeight + 28, 220)}px`;

    const hiddenItemId =
      lastDragView && lastDragView.source !== 'folder'
        ? lastDragView.landingItemId ?? (lastDragView.source === 'desktop' ? lastDragView.item.id : null)
        : null;

    const activeIds = new Set<string>();
    const springTargets = new Map<string, SpringLayoutTarget>();

    for (let idx = 0; idx < displayItems.length; idx += 1) {
      const item = displayItems[idx];
      const rect = packed.rects.get(item.id);
      if (!rect) continue;
      activeIds.add(item.id);

      const isResizing = lastResizePreview?.itemId === item.id;
      const isHidden = hiddenItemId === item.id;
      const isMergeTarget = lastDragView?.mergeTargetId === item.id;
      const width = isResizing ? lastResizePreview!.width : rect.width;
      const height = isResizing ? lastResizePreview!.height : rect.height;

      let slot = tilePool.get(item.id);
      if (!slot) {
        const wrapperEl = document.createElement('div');
        wrapperEl.dataset.hubTileId = item.id;
        const wiggleEl = document.createElement('div');
        wiggleEl.className = 'tile-wiggle-inner';
        const surface = createTileSurface({
          item,
          iconSize: metrics.iconSize,
          cornerRadius: metrics.cornerRadius,
          showLabel: lastSettings.showLabels,
          labelMaxWidth: item.type === 'folder' && item.size === '2x2' ? rect.width + 8 : metrics.pitchX - 6,
          editMode: lastEditMode,
        });
        wiggleEl.appendChild(surface.el);
        wrapperEl.appendChild(wiggleEl);
        slot = {
          wrapperEl,
          wiggleEl,
          surface,
          badgeEl: null,
          item,
          rect,
        };
        tilePool.set(item.id, slot);
        gridEl.appendChild(wrapperEl);
      } else {
        slot.item = item;
        slot.rect = rect;
        slot.surface.update({
          item,
          iconSize: metrics.iconSize,
          cornerRadius: metrics.cornerRadius,
          showLabel: lastSettings.showLabels,
          labelMaxWidth: item.type === 'folder' && item.size === '2x2' ? rect.width + 8 : metrics.pitchX - 6,
          editMode: lastEditMode,
        });
      }

      slot.wrapperEl.dataset.tileSize = item.size;
      let cls = 'tile-slot-wrapper';
      if (isHidden) cls += ' is-hidden-source';
      if (isMergeTarget) cls += ' is-merge-target';
      if (isResizing) cls += ' is-resizing';
      if (slot.wrapperEl.classList.contains('is-animating')) cls += ' is-animating';
      slot.wrapperEl.className = cls;

      slot.wrapperEl.style.width = `${width}px`;
      slot.wrapperEl.style.height = `${height}px`;
      slot.wrapperEl.style.setProperty('--wiggle-dur', `${275 + (idx % 5) * 22}ms`);
      slot.wrapperEl.style.setProperty('--wiggle-delay', `${-(idx % 7) * 52}ms`);

      if (isResizing && lastResizePreview) {
        if (!slot.badgeEl) {
          slot.badgeEl = document.createElement('span');
          slot.badgeEl.className = 'resize-size-badge';
          slot.badgeEl.dataset.testid = 'resize-size-badge';
        }
        slot.badgeEl.textContent = SIZE_LABEL_MAP[lastResizePreview.targetSize] ?? lastResizePreview.targetSize;
        if (slot.badgeEl.parentNode !== slot.wrapperEl) {
          slot.wrapperEl.insertBefore(slot.badgeEl, slot.wiggleEl);
        }
      } else if (slot.badgeEl && slot.badgeEl.parentNode === slot.wrapperEl) {
        slot.wrapperEl.removeChild(slot.badgeEl);
      }

      springTargets.set(item.id, {
        el: slot.wrapperEl,
        x: rect.x,
        y: rect.y,
        scale: isMergeTarget ? 1.08 : 1,
      });
    }

    // Prune stale slots from active page pool
    for (const [id, slot] of tilePool) {
      if (!activeIds.has(id)) {
        slot.surface.destroy();
        if (slot.wrapperEl.parentNode === gridEl) {
          gridEl.removeChild(slot.wrapperEl);
        }
        tilePool.delete(id);
      }
    }

    // Resize ghost footprint
    const resizeGhostRect = lastResizePreview ? packed.rects.get(lastResizePreview.itemId) : undefined;
    if (lastResizePreview && resizeGhostRect) {
      resizeGhostEl.style.transform = `translate3d(${resizeGhostRect.x}px, ${resizeGhostRect.y}px, 0)`;
      resizeGhostEl.style.width = `${resizeGhostRect.width}px`;
      resizeGhostEl.style.height = `${resizeGhostRect.height}px`;
      resizeGhostEl.style.borderRadius = `${Math.max(18, metrics.cornerRadius + 2)}px`;
      if (resizeGhostEl.parentNode !== gridEl) {
        gridEl.insertBefore(resizeGhostEl, gridEl.firstChild);
      }
    } else if (resizeGhostEl.parentNode === gridEl) {
      gridEl.removeChild(resizeGhostEl);
    }

    const snapInitial = !hasPaintedInitial || (widthInitialized && pendingFirstMeasureSnap);
    if (widthInitialized && pendingFirstMeasureSnap) {
      pendingFirstMeasureSnap = false;
    }
    springs.sync(springTargets, {
      pageSwitched,
      initialPaint: snapInitial,
      skipId: lastResizePreview?.itemId ?? null,
    });
    hasPaintedInitial = true;

    // Edge hints
    leftEdgeHintEl.classList.toggle('is-active', lastDragView?.edgeHint === 'left');
    rightEdgeHintEl.classList.toggle('is-active', lastDragView?.edgeHint === 'right');

    // Page dots
    const showDots = lastPages.length > 1 || lastEditMode;
    if (!showDots) {
      if (pageDotsBarEl.parentNode === mainEl) {
        mainEl.removeChild(pageDotsBarEl);
        lastDotsSig = '';
      }
    } else {
      const sig = `${lastPages.map((p) => p.id).join(',')}|${lastCurrentPage}|${lastEditMode}`;
      if (sig !== lastDotsSig) {
        lastDotsSig = sig;
        pageDotsBarEl.textContent = '';
        for (let idx = 0; idx < lastPages.length; idx += 1) {
          const dotBtn = document.createElement('button');
          dotBtn.type = 'button';
          dotBtn.className = idx === lastCurrentPage ? 'page-dot is-active' : 'page-dot';
          dotBtn.setAttribute('aria-label', `第 ${idx + 1} 页`);
          dotBtn.dataset.pageIdx = String(idx);
          pageDotsBarEl.appendChild(dotBtn);
        }
        if (lastEditMode) {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'page-add-dot';
          addBtn.title = '新建桌面分页';
          addBtn.dataset.addPage = 'true';
          addBtn.appendChild(createIcon('plus', { size: 12 }));
          pageDotsBarEl.appendChild(addBtn);
        }
      }
      if (pageDotsBarEl.parentNode !== mainEl) {
        mainEl.appendChild(pageDotsBarEl);
      }
    }
  };

  // ResizeObserver for responsive column metrics
  let widthInitialized = false;
  if (scrollAreaEl.clientWidth > 0) {
    containerWidth = Math.min(scrollAreaEl.clientWidth, 1280);
    widthInitialized = true;
    pendingFirstMeasureSnap = false;
  }
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          const w = scrollAreaEl.clientWidth;
          if (w > 0) {
            const nextW = Math.min(w, 1280);
            if (!widthInitialized) {
              widthInitialized = true;
              containerWidth = nextW;
              renderState();
            } else if (nextW !== containerWidth) {
              containerWidth = nextW;
              renderState();
            }
          }
        })
      : null;
  resizeObserver?.observe(scrollAreaEl);

  // Delegated events on desktop viewport & grid
  mainEl.addEventListener(
    'wheel',
    (ev) => {
      const horizontalDelta =
        Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.shiftKey ? ev.deltaY : 0;
      if (Math.abs(horizontalDelta) < 2) {
        wheelGuard.decay();
        return;
      }
      const dir = wheelGuard.feed(horizontalDelta, performance.now());
      if (dir !== 0 && lastPages.length > 1) {
        callbacks.onFlipPage(dir, false);
      }
    },
    { passive: true },
  );

  mainEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const dotBtn = target.closest<HTMLButtonElement>('[data-page-idx]');
    if (dotBtn) {
      callbacks.onSelectPage(Number(dotBtn.dataset.pageIdx));
      return;
    }
    if (target.closest('[data-add-page]')) {
      callbacks.onAddPage();
      return;
    }

    const tileEl = target.closest<HTMLElement>('[data-hub-tile-id]');
    if (!tileEl) {
      if (lastEditMode) {
        callbacks.onExitEditMode();
      }
      return;
    }

    const slot = tilePool.get(tileEl.dataset.hubTileId ?? '');
    if (!slot) return;

    if (target.closest('.tile-delete-btn')) {
      ev.stopPropagation();
      callbacks.onDeleteItem(slot.item);
      return;
    }

    const bigSlotBtn = target.closest<HTMLElement>('[data-folder-big-idx]');
    if (bigSlotBtn && slot.item.type === 'folder') {
      if (lastEditMode) return;
      ev.stopPropagation();
      const child = slot.item.items[Number(bigSlotBtn.dataset.folderBigIdx)];
      if (child) callbacks.onOpenSite(child, ev.metaKey || ev.ctrlKey);
      return;
    }

    if (target.closest('[data-folder-subcluster]') && slot.item.type === 'folder') {
      ev.stopPropagation();
      callbacks.onOpenFolder(slot.item, tileEl.getBoundingClientRect());
    }
  });

  gridEl.addEventListener('pointerdown', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    const tileEl = target.closest<HTMLElement>('[data-hub-tile-id]');
    if (!tileEl) return;
    const slot = tilePool.get(tileEl.dataset.hubTileId ?? '');
    if (!slot) return;

    if (target.closest('[data-resize-handle]')) {
      callbacks.onStartResizePointerDown(ev, slot.item, slot.rect);
      return;
    }
    if (target.closest('[data-no-drag]')) {
      return;
    }
    callbacks.onStartTilePointerDown(ev, slot.item, 'desktop');
  });

  mainEl.addEventListener('contextmenu', (ev) => {
    const target = ev.target as HTMLElement | null;
    const tileEl = target?.closest<HTMLElement>('[data-hub-tile-id]');
    if (tileEl) {
      const slot = tilePool.get(tileEl.dataset.hubTileId ?? '');
      if (slot) {
        callbacks.onContextMenuTile(ev, slot.item);
        return;
      }
    }
    callbacks.onContextMenuDesktop(ev);
  });

  return {
    el: mainEl,
    gridEl,
    getMetrics: () => lastMetrics,
    render({ pages, currentPage, settings, editMode, dragView, resizePreview }) {
      lastPages = pages;
      lastCurrentPage = currentPage;
      lastSettings = settings;
      lastEditMode = editMode;
      lastDragView = dragView;
      lastResizePreview = resizePreview;
      renderState();
    },
    patchResizePreview(resizePreview: ResizePreviewState | null) {
      lastResizePreview = resizePreview;
      if (!resizePreview) {
        renderState();
        return;
      }
      const slot = tilePool.get(resizePreview.itemId);
      const rect = lastPackedRects.get(resizePreview.itemId);
      if (!slot || !rect) return;

      slot.wrapperEl.classList.add('is-resizing');
      slot.wrapperEl.style.width = `${resizePreview.width}px`;
      slot.wrapperEl.style.height = `${resizePreview.height}px`;
      if (!slot.badgeEl) {
        slot.badgeEl = document.createElement('span');
        slot.badgeEl.className = 'resize-size-badge';
        slot.badgeEl.dataset.testid = 'resize-size-badge';
      }
      slot.badgeEl.textContent = SIZE_LABEL_MAP[resizePreview.targetSize] ?? resizePreview.targetSize;
      if (slot.badgeEl.parentNode !== slot.wrapperEl) {
        slot.wrapperEl.insertBefore(slot.badgeEl, slot.wiggleEl);
      }

      resizeGhostEl.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`;
      resizeGhostEl.style.width = `${rect.width}px`;
      resizeGhostEl.style.height = `${rect.height}px`;
      resizeGhostEl.style.borderRadius = `${Math.max(18, lastMetrics.cornerRadius + 2)}px`;
      if (resizeGhostEl.parentNode !== gridEl) {
        gridEl.insertBefore(resizeGhostEl, gridEl.firstChild);
      }
    },
    destroy() {
      resizeObserver?.disconnect();
      springs.destroy();
      for (const slot of tilePool.values()) {
        slot.surface.destroy();
      }
      tilePool.clear();
    },
  };
}
