import {
  computeResizeTargetSize,
  findDesktopDropIntent,
  getSpanPixelBox,
  packPageItems,
  parseSpan,
  type GridMetrics,
  type PackedRect,
} from '../layout/gridEngine.ts';
import {
  clamp,
  expFollow,
  prefersReducedMotion,
  SPRING_PRESETS,
  stepSpringState,
  type SpringAxisState,
} from '../motion/spring.ts';
import type { DesktopItem, FolderItem, SiteItem, TileSize } from '../types/hub.ts';
import { createTileSurface, type TileSurfaceHandle } from './tileFactory.ts';

export type DragSource = 'desktop' | 'folder';

export interface ActiveDragView {
  item: DesktopItem;
  source: DragSource;
  sourcePageIndex?: number;
  sourceFolderId?: string;
  ghostWidth: number;
  ghostHeight: number;
  iconSize: number;
  cornerRadius: number;
  mergeTargetId: string | null;
  previewOrder: DesktopItem[] | null;
  folderPreviewOrder: SiteItem[] | null;
  edgeHint: 'left' | 'right' | null;
  landingItemId: string | null;
}

export interface ResizePreviewState {
  itemId: string;
  width: number;
  height: number;
  targetSize: TileSize;
  ghostX: number;
  ghostY: number;
  ghostWidth: number;
  ghostHeight: number;
}

export interface InteractionContext {
  getPageItems(): DesktopItem[];
  getMetrics(): GridMetrics;
  getCurrentPage(): number;
  getEditMode(): boolean;
  getOpenFolder(): FolderItem | null;
  getGridEl(): HTMLDivElement | null;
  getFolderCardEl(): HTMLDivElement | null;
  onDragViewChange(view: ActiveDragView | null): void;
  onResizePreviewChange(preview: ResizePreviewState | null): void;
  onEnterEditMode(): void;
  onCommitPageOrder(items: DesktopItem[], sourcePageIndex?: number): void;
  onCommitFolderOrder(folderId: string, items: SiteItem[]): void;
  onMergeItems(
    sourceItem: DesktopItem,
    targetId: string,
    source: DragSource,
    sourceFolderId?: string,
    sourcePageIndex?: number,
  ): void;
  onExtractFromFolderToDesktop(folderId: string, item: SiteItem): void;
  onCloseFolder(): void;
  onResizeItem(itemId: string, size: TileSize): void;
  onFlipPage(dir: -1 | 1, allowCreatePage?: boolean): void;
  onOpenSite(site: SiteItem, metaKey: boolean): void;
  onOpenFolder(folder: FolderItem, originRect: DOMRect): void;
}

export interface InteractionController {
  ghostMountEl: HTMLDivElement;
  startTilePointerDown(
    ev: PointerEvent,
    item: DesktopItem,
    source: DragSource,
    sourceFolderId?: string,
  ): void;
  startResizePointerDown(ev: PointerEvent, item: DesktopItem, packedRect: PackedRect): void;
  destroy(): void;
}

export function createDesktopInteraction(ctx: InteractionContext): InteractionController {
  const ghostMountEl = document.createElement('div');
  let ghostEl: HTMLDivElement | null = null;
  let ghostTile: TileSurfaceHandle | null = null;

  let currentDragView: ActiveDragView | null = null;

  const s = {
    kind: 'idle' as 'idle' | 'pending' | 'drag' | 'resize' | 'landing',
    pointerId: -1,
    downX: 0,
    downY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    offsetX: 0,
    offsetY: 0,
    ghostX: { value: 0, velocity: 0 } as SpringAxisState,
    ghostY: { value: 0, velocity: 0 } as SpringAxisState,
    tilt: { value: 0, velocity: 0 } as SpringAxisState,
    scale: { value: 1, velocity: 0 } as SpringAxisState,
    destX: 0,
    destY: 0,
    item: undefined as DesktopItem | undefined,
    source: undefined as DragSource | undefined,
    sourcePageIndex: undefined as number | undefined,
    sourceFolderId: undefined as string | undefined,
    originRect: undefined as DOMRect | undefined,
    holdTimer: null as number | null,
    mergeTimer: null as number | null,
    pendingMergeId: null as string | null,
    reorderTimer: null as number | null,
    pendingReorderKey: null as string | null,
    pendingReorderItems: null as DesktopItem[] | null,
    edgeTimer: null as number | null,
    pendingEdge: null as 'left' | 'right' | null,
    outsideFolderTimer: null as number | null,
    resizeItem: undefined as DesktopItem | undefined,
    resizeStartW: 0,
    resizeStartH: 0,
    resizeTargetSize: '1x1' as TileSize,
    resizeRect: undefined as PackedRect | undefined,
  };

  let rafId: number | null = null;
  let lastRafTime = 0;

  const unmountGhost = () => {
    if (ghostTile) {
      ghostTile.destroy();
      ghostTile = null;
    }
    if (ghostEl && ghostEl.parentNode === ghostMountEl) {
      ghostMountEl.removeChild(ghostEl);
    }
    ghostEl = null;
  };

  const mountGhost = (view: ActiveDragView) => {
    unmountGhost();
    ghostEl = document.createElement('div');
    ghostEl.className = 'drag-ghost-layer';
    ghostEl.style.width = `${view.ghostWidth}px`;
    ghostEl.style.height = `${view.ghostHeight}px`;
    ghostTile = createTileSurface({
      item: view.item,
      iconSize: view.iconSize,
      cornerRadius: view.cornerRadius,
      showLabel: false,
      editMode: false,
      isGhost: true,
    });
    ghostEl.appendChild(ghostTile.el);
    ghostMountEl.appendChild(ghostEl);
    updateGhostDom();
  };

  const setSyncedDragView = (next: ActiveDragView | null) => {
    currentDragView = next;
    if (!next) {
      unmountGhost();
    } else if (!ghostEl) {
      mountGhost(next);
    }
    ctx.onDragViewChange(next);
  };

  const clearAllTimers = () => {
    if (s.holdTimer !== null) window.clearTimeout(s.holdTimer);
    if (s.mergeTimer !== null) window.clearTimeout(s.mergeTimer);
    if (s.reorderTimer !== null) window.clearTimeout(s.reorderTimer);
    if (s.edgeTimer !== null) window.clearTimeout(s.edgeTimer);
    if (s.outsideFolderTimer !== null) window.clearTimeout(s.outsideFolderTimer);
    s.holdTimer = null;
    s.mergeTimer = null;
    s.pendingMergeId = null;
    s.reorderTimer = null;
    s.pendingReorderKey = null;
    s.pendingReorderItems = null;
    s.edgeTimer = null;
    s.pendingEdge = null;
    s.outsideFolderTimer = null;
  };

  const stopGhostLoop = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastRafTime = 0;
  };

  const updateGhostDom = () => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${s.ghostX.value.toFixed(2)}px, ${s.ghostY.value.toFixed(2)}px, 0) scale(${s.scale.value.toFixed(4)}) rotate(${s.tilt.value.toFixed(2)}deg)`;
  };

  const tickGhost = (now: number) => {
    const rawDt = lastRafTime ? (now - lastRafTime) / 1000 : 1 / 60;
    lastRafTime = now;

    if (s.kind === 'drag') {
      const targetX = s.lastX - s.offsetX;
      const targetY = s.lastY - s.offsetY;
      const dx = targetX - s.ghostX.value;
      s.ghostX.value = expFollow(s.ghostX.value, targetX, 38, rawDt);
      s.ghostY.value = expFollow(s.ghostY.value, targetY, 38, rawDt);
      const targetTilt = clamp(dx * 0.22, -10, 10);
      s.tilt.value = expFollow(s.tilt.value, targetTilt, 16, rawDt);
      s.scale.value = expFollow(s.scale.value, 1.055, 22, rawDt);
      updateGhostDom();
      rafId = window.requestAnimationFrame(tickGhost);
      return;
    }

    if (s.kind === 'landing') {
      if (prefersReducedMotion()) {
        s.kind = 'idle';
        stopGhostLoop();
        setSyncedDragView(null);
        return;
      }
      const sx = stepSpringState(s.ghostX, s.destX, SPRING_PRESETS.snappy, rawDt);
      const sy = stepSpringState(s.ghostY, s.destY, SPRING_PRESETS.snappy, rawDt);
      const st = stepSpringState(s.tilt, 0, SPRING_PRESETS.snappy, rawDt);
      const ss = stepSpringState(s.scale, 1, SPRING_PRESETS.snappy, rawDt);
      updateGhostDom();

      if (sx && sy && st && ss) {
        s.kind = 'idle';
        stopGhostLoop();
        setSyncedDragView(null);
      } else {
        rafId = window.requestAnimationFrame(tickGhost);
      }
      return;
    }

    stopGhostLoop();
  };

  const startGhostLoop = () => {
    if (rafId !== null) return;
    lastRafTime = performance.now();
    rafId = window.requestAnimationFrame(tickGhost);
  };

  const computeReorderPreview = (
    items: DesktopItem[],
    dragged: DesktopItem,
    targetIndex: number,
  ): DesktopItem[] => {
    const without = items.filter((i) => i.id !== dragged.id);
    const clampedIdx = clamp(targetIndex, 0, without.length);
    const next = [...without];
    next.splice(clampedIdx, 0, dragged);
    return next;
  };

  const handlePointerMove = (ev: PointerEvent) => {
    if (s.kind === 'idle' || s.kind === 'landing') return;
    if (ev.pointerId !== s.pointerId) return;

    const metrics = ctx.getMetrics();
    const pageItems = ctx.getPageItems();
    const openFolder = ctx.getOpenFolder();

    if (s.kind === 'resize' && s.resizeItem && s.resizeRect) {
      const dx = ev.clientX - s.downX;
      const dy = ev.clientY - s.downY;
      const maxW = getSpanPixelBox(2, 1, metrics).width + 24;
      const maxH = getSpanPixelBox(1, 2, metrics).height + 24;
      const minW = Math.max(48, metrics.iconSize - 10);
      const minH = Math.max(48, metrics.iconSize - 10);

      const nextW = clamp(s.resizeStartW + dx, minW, maxW);
      const nextH = clamp(s.resizeStartH + dy, minH, maxH);
      const targetSize = computeResizeTargetSize(s.resizeItem.type, nextW, nextH, metrics);
      const span = parseSpan(targetSize);
      const ghostBox = getSpanPixelBox(span.spanW, span.spanH, metrics);

      if (s.resizeTargetSize !== targetSize) {
        s.resizeTargetSize = targetSize;
        ctx.onResizeItem(s.resizeItem.id, targetSize);
      }

      ctx.onResizePreviewChange({
        itemId: s.resizeItem.id,
        width: nextW,
        height: nextH,
        targetSize,
        ghostX: s.resizeRect.x,
        ghostY: s.resizeRect.y,
        ghostWidth: ghostBox.width,
        ghostHeight: ghostBox.height,
      });
      return;
    }

    if (s.kind === 'pending') {
      const dist = Math.hypot(ev.clientX - s.downX, ev.clientY - s.downY);
      if (dist < 6) return;

      if (s.holdTimer !== null) {
        window.clearTimeout(s.holdTimer);
        s.holdTimer = null;
      }

      if (!s.item || !s.originRect || !s.source) {
        s.kind = 'idle';
        return;
      }

      s.kind = 'drag';
      s.lastX = ev.clientX;
      s.lastY = ev.clientY;
      s.lastTime = performance.now();
      s.offsetX = s.downX - s.originRect.left;
      s.offsetY = s.downY - s.originRect.top;
      s.ghostX = { value: s.originRect.left, velocity: 0 };
      s.ghostY = { value: s.originRect.top, velocity: 0 };
      s.tilt = { value: 0, velocity: 0 };
      s.scale = { value: 1, velocity: 0 };

      setSyncedDragView({
        item: s.item,
        source: s.source,
        sourcePageIndex: s.sourcePageIndex,
        sourceFolderId: s.sourceFolderId,
        ghostWidth: s.originRect.width,
        ghostHeight: s.originRect.height,
        iconSize: metrics.iconSize,
        cornerRadius: metrics.cornerRadius,
        mergeTargetId: null,
        previewOrder: null,
        folderPreviewOrder: null,
        edgeHint: null,
        landingItemId: null,
      });

      startGhostLoop();
    }

    if (s.kind === 'drag' && s.item) {
      const now = performance.now();
      const dtMs = Math.max(8, now - s.lastTime);
      const speed = Math.hypot(ev.clientX - s.lastX, ev.clientY - s.lastY) / dtMs;
      s.lastX = ev.clientX;
      s.lastY = ev.clientY;
      s.lastTime = now;

      const currentView = currentDragView;
      if (!currentView) return;

      const folderCardEl = ctx.getFolderCardEl();
      if (s.source === 'folder' && openFolder && folderCardEl) {
        const cardRect = folderCardEl.getBoundingClientRect();
        const insideCard =
          ev.clientX >= cardRect.left - 18 &&
          ev.clientX <= cardRect.right + 18 &&
          ev.clientY >= cardRect.top - 18 &&
          ev.clientY <= cardRect.bottom + 18;

        if (!insideCard) {
          if (s.outsideFolderTimer === null) {
            const folderId = s.sourceFolderId ?? openFolder.id;
            const draggedSite = s.item as SiteItem;
            s.outsideFolderTimer = window.setTimeout(() => {
              s.outsideFolderTimer = null;
              s.source = 'desktop';
              s.sourceFolderId = undefined;
              ctx.onExtractFromFolderToDesktop(folderId, draggedSite);
              ctx.onCloseFolder();
              if (currentDragView) {
                setSyncedDragView({
                  ...currentDragView,
                  source: 'desktop',
                  sourceFolderId: undefined,
                  folderPreviewOrder: null,
                });
              }
            }, 220);
          }
        } else {
          if (s.outsideFolderTimer !== null) {
            window.clearTimeout(s.outsideFolderTimer);
            s.outsideFolderTimer = null;
          }
          const slotNodes = folderCardEl.querySelectorAll<HTMLElement>('[data-folder-slot-id]');
          const folderItems = currentView.folderPreviewOrder ?? openFolder.items;
          let bestIdx = 0;
          let bestDist = Number.POSITIVE_INFINITY;
          slotNodes.forEach((node) => {
            const id = node.dataset.folderSlotId;
            const idx = folderItems.findIndex((i) => i.id === id);
            if (idx < 0) return;
            const r = node.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const d = (ev.clientX - cx) ** 2 + (ev.clientY - cy) ** 2;
            if (d < bestDist) {
              bestDist = d;
              bestIdx = idx;
            }
          });
          const without = folderItems.filter((i) => i.id !== s.item!.id);
          const nextFolderOrder = [...without];
          nextFolderOrder.splice(clamp(bestIdx, 0, without.length), 0, s.item as SiteItem);
          const changed =
            nextFolderOrder.length !== folderItems.length ||
            nextFolderOrder.some((it, i) => it.id !== folderItems[i]?.id);
          if (changed) {
            setSyncedDragView({ ...currentView, folderPreviewOrder: nextFolderOrder });
          }
        }
        return;
      }

      // Edge page flip
      let nextEdge: 'left' | 'right' | null = null;
      if (ev.clientX < 42 && ctx.getCurrentPage() > 0) {
        nextEdge = 'left';
      } else if (ev.clientX > window.innerWidth - 42) {
        nextEdge = 'right';
      }
      if (nextEdge !== s.pendingEdge) {
        if (s.edgeTimer !== null) {
          window.clearTimeout(s.edgeTimer);
          s.edgeTimer = null;
        }
        s.pendingEdge = nextEdge;
        if (nextEdge) {
          const dir = nextEdge === 'left' ? -1 : 1;
          s.edgeTimer = window.setTimeout(() => {
            s.edgeTimer = null;
            ctx.onFlipPage(dir, true);
          }, 520);
        }
        if (currentView.edgeHint !== nextEdge) {
          setSyncedDragView({ ...currentView, edgeHint: nextEdge });
        }
      }

      const gridEl = ctx.getGridEl();
      if (!gridEl) return;

      const gridRect = gridEl.getBoundingClientRect();
      const relX = ev.clientX - gridRect.left;
      const relY = ev.clientY - gridRect.top;

      const activeList = currentView.previewOrder ?? pageItems;
      const { rects } = packPageItems(activeList, metrics);
      const intent = findDesktopDropIntent(relX, relY, s.item, activeList, rects);

      if (intent.kind === 'merge') {
        if (s.reorderTimer !== null) {
          window.clearTimeout(s.reorderTimer);
          s.reorderTimer = null;
          s.pendingReorderKey = null;
          s.pendingReorderItems = null;
        }
        if (s.pendingMergeId !== intent.targetId) {
          if (s.mergeTimer !== null) {
            window.clearTimeout(s.mergeTimer);
          }
          s.pendingMergeId = intent.targetId;
          const targetId = intent.targetId;
          const delayMs = speed < 0.25 ? 85 : 120;
          s.mergeTimer = window.setTimeout(() => {
            s.mergeTimer = null;
            if (currentDragView && s.pendingMergeId === targetId) {
              setSyncedDragView({
                ...currentDragView,
                mergeTargetId: targetId,
              });
            }
          }, delayMs);
        }
      } else {
        if (s.mergeTimer !== null) {
          window.clearTimeout(s.mergeTimer);
          s.mergeTimer = null;
        }
        s.pendingMergeId = null;

        const baseList = pageItems.some((it) => it.id === s.item!.id)
          ? pageItems
          : [...pageItems, s.item];
        const basePack = packPageItems(baseList, metrics);
        const reorderIntent = findDesktopDropIntent(relX, relY, s.item, baseList, basePack.rects);
        const idx = reorderIntent.kind === 'reorder' ? reorderIntent.targetIndex : intent.targetIndex;
        const nextOrder = computeReorderPreview(baseList, s.item, idx);

        const orderChanged =
          !currentView.previewOrder ||
          nextOrder.length !== currentView.previewOrder.length ||
          nextOrder.some((it, i) => it.id !== currentView.previewOrder![i]?.id);

        if (currentView.mergeTargetId !== null) {
          setSyncedDragView({
            ...currentView,
            mergeTargetId: null,
          });
        }

        if (orderChanged) {
          const key = nextOrder.map((it) => it.id).join(',');
          s.pendingReorderItems = nextOrder;
          if (s.pendingReorderKey !== key) {
            if (s.reorderTimer !== null) {
              window.clearTimeout(s.reorderTimer);
            }
            s.pendingReorderKey = key;
            s.reorderTimer = window.setTimeout(() => {
              s.reorderTimer = null;
              if (currentDragView && s.pendingReorderKey === key && !currentDragView.mergeTargetId) {
                setSyncedDragView({
                  ...currentDragView,
                  mergeTargetId: null,
                  previewOrder: nextOrder,
                });
              }
            }, 115);
          }
        } else {
          s.pendingReorderKey = null;
          s.pendingReorderItems = null;
        }
      }
    }
  };

  const handlePointerUp = (ev: PointerEvent) => {
    if (s.kind === 'idle' || s.kind === 'landing') return;
    if (ev.pointerId !== s.pointerId) return;

    const pendingMerge = s.pendingMergeId;
    const pendingReorder = s.pendingReorderItems;
    clearAllTimers();

    if (s.kind === 'resize') {
      s.kind = 'idle';
      ctx.onResizePreviewChange(null);
      return;
    }

    if (s.kind === 'pending') {
      s.kind = 'idle';
      if (s.item && s.originRect) {
        if (s.item.type === 'folder') {
          ctx.onOpenFolder(s.item, s.originRect);
        } else if (!ctx.getEditMode()) {
          ctx.onOpenSite(s.item, ev.metaKey || ev.ctrlKey);
        }
      }
      return;
    }

    if (s.kind === 'drag' && s.item) {
      const view = currentDragView;
      const itemId = s.item.id;
      let landingTargetId: string | null = itemId;
      const resolvedMergeId = view?.mergeTargetId ?? pendingMerge;
      const finalOrder = view?.previewOrder ?? pendingReorder;
      const openFolder = ctx.getOpenFolder();

      if (view?.source === 'folder' && openFolder) {
        if (view.folderPreviewOrder) {
          ctx.onCommitFolderOrder(openFolder.id, view.folderPreviewOrder);
        }
      } else if (resolvedMergeId && s.item.type === 'site') {
        ctx.onMergeItems(
          s.item,
          resolvedMergeId,
          view?.source ?? 'desktop',
          view?.sourceFolderId,
          view?.sourcePageIndex,
        );
        landingTargetId = null;
      } else if (finalOrder) {
        ctx.onCommitPageOrder(finalOrder, view?.sourcePageIndex);
      }

      if (!landingTargetId || prefersReducedMotion()) {
        s.kind = 'idle';
        stopGhostLoop();
        setSyncedDragView(null);
        return;
      }

      s.kind = 'landing';
      s.ghostX.velocity = 0;
      s.ghostY.velocity = 0;
      s.tilt.velocity = 0;
      s.scale.velocity = 0;
      setSyncedDragView(view ? { ...view, landingItemId: landingTargetId } : null);

      window.requestAnimationFrame(() => {
        const targetNode = document.querySelector<HTMLElement>(
          `[data-hub-tile-id="${CSS.escape(landingTargetId!)}"]`,
        );
        if (!targetNode) {
          s.kind = 'idle';
          stopGhostLoop();
          setSyncedDragView(null);
          return;
        }
        const rect = targetNode.getBoundingClientRect();
        s.destX = rect.left;
        s.destY = rect.top;
        startGhostLoop();
      });
    }
  };

  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  window.addEventListener('pointerup', handlePointerUp);
  window.addEventListener('pointercancel', handlePointerUp);

  return {
    ghostMountEl,
    startTilePointerDown(
      ev: PointerEvent,
      item: DesktopItem,
      source: DragSource,
      sourceFolderId?: string,
    ) {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement;
      if (target.closest('[data-no-drag]') || target.closest('[data-resize-handle]')) {
        return;
      }

      const tileEl =
        (target.closest('[data-hub-tile-id]') as HTMLElement | null) ??
        (ev.currentTarget as HTMLElement);

      clearAllTimers();
      if (s.kind === 'landing') {
        stopGhostLoop();
        setSyncedDragView(null);
      }

      const originRect = tileEl.getBoundingClientRect();
      s.kind = 'pending';
      s.pointerId = ev.pointerId;
      s.downX = ev.clientX;
      s.downY = ev.clientY;
      s.lastX = ev.clientX;
      s.lastY = ev.clientY;
      s.item = item;
      s.source = source;
      s.sourcePageIndex = source === 'desktop' ? ctx.getCurrentPage() : undefined;
      s.sourceFolderId = sourceFolderId;
      s.originRect = originRect;

      if (!ctx.getEditMode() && source !== 'folder') {
        s.holdTimer = window.setTimeout(() => {
          s.holdTimer = null;
          if (s.kind === 'pending') {
            ctx.onEnterEditMode();
          }
        }, 420);
      }
    },
    startResizePointerDown(ev: PointerEvent, item: DesktopItem, packedRect: PackedRect) {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      ev.preventDefault();

      clearAllTimers();
      if (s.kind === 'landing') {
        stopGhostLoop();
        setSyncedDragView(null);
      }

      const target = ev.target as HTMLElement;
      const tileEl =
        (target.closest('[data-hub-tile-id]') as HTMLElement | null) ??
        (ev.currentTarget as HTMLElement);
      const rect = tileEl.getBoundingClientRect();

      s.kind = 'resize';
      s.pointerId = ev.pointerId;
      s.downX = ev.clientX;
      s.downY = ev.clientY;
      s.resizeItem = item;
      s.resizeStartW = rect.width;
      s.resizeStartH = rect.height;
      s.resizeTargetSize = item.size;
      s.resizeRect = packedRect;

      ctx.onResizePreviewChange({
        itemId: item.id,
        width: rect.width,
        height: rect.height,
        targetSize: item.size,
        ghostX: packedRect.x,
        ghostY: packedRect.y,
        ghostWidth: packedRect.width,
        ghostHeight: packedRect.height,
      });
    },
    destroy() {
      clearAllTimers();
      stopGhostLoop();
      unmountGhost();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    },
  };
}
