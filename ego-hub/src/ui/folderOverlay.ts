import {
  prefersReducedMotion,
  SPRING_PRESETS,
  stepSpringState,
  type SpringAxisState,
} from '../motion/spring.ts';
import type { FolderItem, SiteItem } from '../types/hub.ts';
import { createIcon } from '../utils/icons.ts';
import { createFaviconEl, type FaviconHandle } from './faviconEl.ts';
import type { ActiveDragView, DragSource } from './interaction.ts';

interface FolderSlotHandle {
  slotEl: HTMLDivElement;
  iconEl: HTMLDivElement;
  favicon: FaviconHandle;
  labelEl: HTMLSpanElement;
  deleteBtn: HTMLButtonElement | null;
  site: SiteItem;
}

export interface FolderOverlayCallbacks {
  onCloseStart(): void;
  onCloseComplete(): void;
  onRenameFolder(folderId: string, nextTitle: string): void;
  onRemoveFromFolder(folderId: string, siteId: string): void;
  onStartTilePointerDown(
    ev: PointerEvent,
    item: SiteItem,
    source: DragSource,
    sourceFolderId: string,
  ): void;
  onContextMenuTile(ev: MouseEvent, item: SiteItem, folderId: string): void;
}

export interface FolderOverlayController {
  mountEl: HTMLDivElement;
  cardEl: HTMLDivElement;
  isOpen(): boolean;
  isEditingTitle(): boolean;
  cancelTitleEdit(): void;
  triggerClose(): void;
  render(opts: {
    folder: FolderItem | null;
    originRect: DOMRect | null;
    editMode: boolean;
    dragView: ActiveDragView | null;
  }): void;
  destroy(): void;
}

export function createFolderOverlay(callbacks: FolderOverlayCallbacks): FolderOverlayController {
  const mountEl = document.createElement('div');
  const backdropEl = document.createElement('div');
  backdropEl.className = 'folder-backdrop';
  backdropEl.dataset.testid = 'folder-overlay';

  const stageEl = document.createElement('div');
  stageEl.className = 'folder-overlay-stage';

  const titleWrapEl = document.createElement('div');
  titleWrapEl.className = 'folder-title-input-wrap';

  const titleBtnEl = document.createElement('button');
  titleBtnEl.type = 'button';
  titleBtnEl.className = 'folder-title-btn';
  titleBtnEl.dataset.testid = 'folder-title-btn';
  titleBtnEl.title = '点击重命名文件夹';

  const titleInputEl = document.createElement('input');
  titleInputEl.className = 'folder-title-input';
  titleInputEl.dataset.testid = 'folder-title-input';

  titleWrapEl.appendChild(titleBtnEl);

  const cardEl = document.createElement('div');
  cardEl.className = 'folder-glass-card';
  cardEl.dataset.testid = 'folder-glass-card';

  const emptyEl = document.createElement('div');
  emptyEl.style.cssText = 'padding:32px 16px;text-align:center;color:var(--text-muted);font-size:13px';
  emptyEl.textContent = '拖入图标';

  const innerGridEl = document.createElement('div');
  innerGridEl.className = 'folder-inner-grid';

  stageEl.append(titleWrapEl, cardEl);
  backdropEl.appendChild(stageEl);

  const slotPool = new Map<string, FolderSlotHandle>();

  let activeFolder: FolderItem | null = null;
  let activeOriginRect: DOMRect | null = null;
  let activeEditMode = false;
  let isClosing = false;
  let editingTitle = false;
  let morphRaf: number | null = null;

  const clearMorphRaf = () => {
    if (morphRaf !== null) {
      window.cancelAnimationFrame(morphRaf);
      morphRaf = null;
    }
  };

  const animateMorph = (opening: boolean, done?: () => void) => {
    clearMorphRaf();
    if (!activeOriginRect || prefersReducedMotion()) {
      cardEl.style.transform = opening ? 'translate3d(0, 0, 0) scale(1)' : 'scale(0.86)';
      cardEl.style.opacity = opening ? '1' : '0';
      done?.();
      return;
    }

    const targetRect = cardEl.getBoundingClientRect();
    const dx =
      activeOriginRect.left +
      activeOriginRect.width / 2 -
      (targetRect.left + targetRect.width / 2);
    const dy =
      activeOriginRect.top +
      activeOriginRect.height / 2 -
      (targetRect.top + targetRect.height / 2);
    const startScale = Math.max(
      0.18,
      Math.min(0.65, activeOriginRect.width / Math.max(1, targetRect.width)),
    );

    const x: SpringAxisState = { value: opening ? dx : 0, velocity: 0 };
    const y: SpringAxisState = { value: opening ? dy : 0, velocity: 0 };
    const s: SpringAxisState = { value: opening ? startScale : 1, velocity: 0 };
    const toX = opening ? 0 : dx;
    const toY = opening ? 0 : dy;
    const toS = opening ? 1 : startScale;
    let lastTime = performance.now();
    const startTime = lastTime;

    const step = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      const sx = stepSpringState(x, toX, SPRING_PRESETS.folderMorph, dt);
      const sy = stepSpringState(y, toY, SPRING_PRESETS.folderMorph, dt);
      const ss = stepSpringState(s, toS, SPRING_PRESETS.folderMorph, dt);

      cardEl.style.transform = `translate3d(${x.value.toFixed(2)}px, ${y.value.toFixed(2)}px, 0) scale(${s.value.toFixed(4)})`;
      if (!opening) {
        const progress = Math.min(1, Math.abs(s.value - 1) / Math.max(0.01, 1 - startScale));
        cardEl.style.opacity = `${Math.max(0, 1 - progress * 1.15).toFixed(3)}`;
      } else {
        cardEl.style.opacity = '1';
      }

      const closeEnough =
        !opening &&
        (now - startTime > 360 ||
          (Math.abs(s.value - toS) < 0.025 && Math.abs(x.value - toX) < 4));

      if ((sx && sy && ss) || closeEnough) {
        morphRaf = null;
        done?.();
      } else {
        morphRaf = window.requestAnimationFrame(step);
      }
    };

    morphRaf = window.requestAnimationFrame(step);
  };

  const commitRename = () => {
    if (!editingTitle || !activeFolder) return;
    editingTitle = false;
    titleWrapEl.replaceChildren(titleBtnEl);
    const trimmed = titleInputEl.value.trim();
    if (trimmed && trimmed !== activeFolder.title) {
      callbacks.onRenameFolder(activeFolder.id, trimmed);
    }
  };

  titleBtnEl.addEventListener('click', () => {
    if (!activeFolder) return;
    editingTitle = true;
    titleInputEl.value = activeFolder.title;
    titleWrapEl.replaceChildren(titleInputEl);
    titleInputEl.focus();
    titleInputEl.select();
  });

  titleInputEl.addEventListener('blur', commitRename);
  titleInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitRename();
  });

  const triggerClose = () => {
    if (!activeFolder || isClosing) return;
    isClosing = true;
    backdropEl.className = 'folder-backdrop';
    titleWrapEl.style.opacity = '0';
    titleWrapEl.style.transform = 'translateY(8px)';
    callbacks.onCloseStart();
    animateMorph(false, () => {
      callbacks.onCloseComplete();
    });
  };

  backdropEl.addEventListener('click', (e) => {
    if (e.target === backdropEl) triggerClose();
  });

  innerGridEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !activeFolder) return;
    const delBtn = target.closest('.tile-delete-btn');
    if (delBtn) {
      ev.stopPropagation();
      const slotEl = target.closest<HTMLElement>('[data-folder-slot-id]');
      if (slotEl?.dataset.folderSlotId) {
        callbacks.onRemoveFromFolder(activeFolder.id, slotEl.dataset.folderSlotId);
      }
    }
  });

  innerGridEl.addEventListener('pointerdown', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !activeFolder) return;
    if (target.closest('[data-no-drag]')) return;
    const slotEl = target.closest<HTMLElement>('[data-folder-slot-id]');
    if (!slotEl) return;
    const slot = slotPool.get(slotEl.dataset.folderSlotId ?? '');
    if (!slot) return;
    callbacks.onStartTilePointerDown(ev, slot.site, 'folder', activeFolder.id);
  });

  innerGridEl.addEventListener('contextmenu', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !activeFolder) return;
    const slotEl = target.closest<HTMLElement>('[data-folder-slot-id]');
    if (!slotEl) return;
    const slot = slotPool.get(slotEl.dataset.folderSlotId ?? '');
    if (slot) {
      callbacks.onContextMenuTile(ev, slot.site, activeFolder.id);
    }
  });

  const clearSlots = () => {
    for (const slot of slotPool.values()) {
      slot.favicon.destroy();
    }
    slotPool.clear();
    innerGridEl.textContent = '';
  };

  return {
    mountEl,
    cardEl,
    isOpen: () => Boolean(activeFolder),
    isEditingTitle: () => editingTitle,
    cancelTitleEdit() {
      if (!editingTitle) return;
      editingTitle = false;
      titleWrapEl.replaceChildren(titleBtnEl);
    },
    triggerClose,
    render({ folder, originRect, editMode, dragView }) {
      const prevFolderId = activeFolder?.id ?? null;
      activeFolder = folder;
      activeOriginRect = originRect;
      activeEditMode = editMode;

      if (!folder) {
        clearMorphRaf();
        isClosing = false;
        editingTitle = false;
        clearSlots();
        if (backdropEl.parentNode === mountEl) {
          mountEl.removeChild(backdropEl);
        }
        return;
      }

      const newlyOpened = prevFolderId !== folder.id;
      if (newlyOpened) {
        isClosing = false;
        editingTitle = false;
        titleWrapEl.replaceChildren(titleBtnEl);
      }

      if (titleBtnEl.textContent !== folder.title) {
        titleBtnEl.textContent = folder.title;
      }

      const displayItems =
        dragView?.source === 'folder' && dragView.folderPreviewOrder
          ? dragView.folderPreviewOrder
          : folder.items;

      if (displayItems.length === 0) {
        clearSlots();
        if (cardEl.firstChild !== emptyEl || cardEl.childElementCount !== 1) {
          cardEl.replaceChildren(emptyEl);
        }
      } else {
        if (cardEl.firstChild !== innerGridEl || cardEl.childElementCount !== 1) {
          cardEl.replaceChildren(innerGridEl);
        }
        const activeIds = new Set<string>();
        for (let i = 0; i < displayItems.length; i += 1) {
          const site = displayItems[i];
          activeIds.add(site.id);
          const isHidden =
            (dragView?.source === 'folder' && dragView.item.id === site.id) ||
            dragView?.landingItemId === site.id;

          let slot = slotPool.get(site.id);
          if (!slot) {
            const slotEl = document.createElement('div');
            slotEl.dataset.folderSlotId = site.id;
            slotEl.dataset.hubTileId = site.id;

            const iconEl = document.createElement('div');
            iconEl.className = 'folder-slot-icon';
            const favicon = createFaviconEl({
              url: site.url,
              title: site.title,
              customIconUrl: site.customIconUrl,
              iconMode: site.iconMode,
              fontSize: 28,
            });
            iconEl.appendChild(favicon.el);

            const labelEl = document.createElement('span');
            labelEl.className = 'folder-slot-label';
            labelEl.textContent = site.title;

            slotEl.append(iconEl, labelEl);
            slot = { slotEl, iconEl, favicon, labelEl, deleteBtn: null, site };
            slotPool.set(site.id, slot);
          } else {
            slot.site = site;
            slot.favicon.update({
              url: site.url,
              title: site.title,
              customIconUrl: site.customIconUrl,
              iconMode: site.iconMode,
              fontSize: 28,
            });
            if (slot.labelEl.textContent !== site.title) {
              slot.labelEl.textContent = site.title;
            }
          }

          slot.slotEl.className = isHidden ? 'folder-slot-item is-hidden-source' : 'folder-slot-item';
          slot.slotEl.style.cursor = activeEditMode ? 'grab' : 'pointer';

          if (activeEditMode) {
            if (!slot.deleteBtn) {
              slot.deleteBtn = document.createElement('button');
              slot.deleteBtn.type = 'button';
              slot.deleteBtn.className = 'tile-delete-btn';
              slot.deleteBtn.dataset.noDrag = 'true';
              slot.deleteBtn.appendChild(createIcon('x', { size: 13, strokeWidth: 2.6 }));
            }
            slot.deleteBtn.setAttribute('aria-label', `移除 ${site.title}`);
            if (slot.deleteBtn.parentNode !== slot.slotEl) {
              slot.slotEl.appendChild(slot.deleteBtn);
            }
          } else if (slot.deleteBtn && slot.deleteBtn.parentNode === slot.slotEl) {
            slot.slotEl.removeChild(slot.deleteBtn);
          }

          const currentAtIdx = innerGridEl.children[i];
          if (currentAtIdx !== slot.slotEl) {
            innerGridEl.insertBefore(slot.slotEl, currentAtIdx ?? null);
          }
        }

        for (const [id, slot] of slotPool) {
          if (!activeIds.has(id)) {
            slot.favicon.destroy();
            if (slot.slotEl.parentNode === innerGridEl) {
              innerGridEl.removeChild(slot.slotEl);
            }
            slotPool.delete(id);
          }
        }
      }

      if (backdropEl.parentNode !== mountEl) {
        mountEl.appendChild(backdropEl);
      }

      if (newlyOpened) {
        backdropEl.className = 'folder-backdrop';
        titleWrapEl.style.opacity = '0';
        titleWrapEl.style.transform = 'translateY(8px)';
        cardEl.style.transform = 'translate3d(0, 0, 0) scale(1)';
        cardEl.style.opacity = '1';

        window.requestAnimationFrame(() => {
          backdropEl.className = 'folder-backdrop is-open';
          titleWrapEl.style.opacity = '1';
          titleWrapEl.style.transform = 'translateY(0)';
          animateMorph(true);
        });
      }
    },
    destroy() {
      clearMorphRaf();
      clearSlots();
    },
  };
}
