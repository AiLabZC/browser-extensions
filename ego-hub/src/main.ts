import './styles/tokens.css';
import './styles/global.css';

import { createDefaultState, createUid } from './data/defaults.ts';
import type { GridMetrics } from './layout/gridEngine.ts';
import {
  exportHubStateJson,
  getWarmIconCacheSync,
  loadAuthoritativeHubData,
  loadWarmHubStateSync,
  parseImportedHubState,
  saveHubStateNow,
  saveWallpaperUrl,
  scheduleSaveHubState,
  subscribeStorageChanges,
} from './storage/hubStorage.ts';
import type {
  DesktopItem,
  FolderItem,
  FolderSize,
  HubSettings,
  HubState,
  SiteItem,
  TileSize,
} from './types/hub.ts';
import { resolveFavicon } from './utils/favicon.ts';
import { createDesktopGrid } from './ui/desktopGrid.ts';
import { createFolderOverlay } from './ui/folderOverlay.ts';
import {
  createDesktopInteraction,
  type ActiveDragView,
  type DragSource,
  type ResizePreviewState,
} from './ui/interaction.ts';
import {
  createAppearancePopover,
  createContextMenu,
  createSiteModal,
  createToastController,
  type ContextMenuState,
  type ContextMenuTarget,
  type SiteModalSaveData,
  type SiteModalTarget,
} from './ui/modals.ts';
import { createTopBar } from './ui/topBar.ts';
import { applyDocumentSurface, createWallpaperController } from './ui/wallpaper.ts';

function bootEgoHub(): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) return;

  // Synchronous warm boot for Frame-0 instant paint.
  getWarmIconCacheSync();
  const warmState = loadWarmHubStateSync();
  let state: HubState = warmState ?? createDefaultState();
  const warmStateJson = warmState ? JSON.stringify(warmState) : '';

  applyDocumentSurface(state.settings);

  let editMode = false;
  let appearanceOpen = false;
  let openFolderState: { folderId: string; originRect: DOMRect | null } | null = null;
  let folderClosing = false;
  let dragView: ActiveDragView | null = null;
  let resizePreview: ResizePreviewState | null = null;
  let modalTarget: SiteModalTarget | null = null;
  let metrics: GridMetrics = {
    cols: 8,
    iconSize: state.settings.iconSize,
    gapX: 26,
    gapY: 16,
    cellW: state.settings.iconSize,
    cellH: state.settings.iconSize + (state.settings.showLabels ? 20 : 0),
    pitchX: state.settings.iconSize + 26,
    pitchY: state.settings.iconSize + (state.settings.showLabels ? 20 : 0) + 16,
    iconOffsetX: 0,
    labelHeight: state.settings.showLabels ? 20 : 0,
    gridWidth: 758,
    cornerRadius: Math.round(state.settings.iconSize * 0.235),
  };

  const findOpenFolder = (): FolderItem | null => {
    if (!openFolderState) return null;
    for (const page of state.pages) {
      const found = page.items.find(
        (it): it is FolderItem => it.type === 'folder' && it.id === openFolderState!.folderId,
      );
      if (found) return found;
    }
    return null;
  };

  const shellEl = document.createElement('div');
  shellEl.className = 'hub-shell';

  const wallpaperCtrl = createWallpaperController();
  const stageEl = document.createElement('div');
  stageEl.className = 'hub-stage';

  const toastCtrl = createToastController();

  const renderAll = () => {
    const openFolder = findOpenFolder();
    if (openFolderState && !openFolder) {
      openFolderState = null;
      folderClosing = false;
    }

    wallpaperCtrl.update(state.settings);
    stageEl.className =
      openFolder && !folderClosing ? 'hub-stage is-folder-blurred' : 'hub-stage';

    topBarCtrl.update({
      pages: state.pages,
      settings: state.settings,
      editMode,
      appearanceOpen,
    });

    desktopGridCtrl.render({
      pages: state.pages,
      currentPage: state.currentPage,
      settings: state.settings,
      editMode,
      dragView,
      resizePreview,
    });

    folderOverlayCtrl.render({
      folder: openFolder,
      originRect: openFolderState?.originRect ?? null,
      editMode,
      dragView,
    });

    appearanceCtrl.render(appearanceOpen, state.settings);
  };

  const updateState = (updater: (prev: HubState) => HubState, persist = true) => {
    const next = updater(state);
    if (next === state) return;
    state = next;
    if (persist) {
      scheduleSaveHubState(state);
    }
    renderAll();
  };

  const openSite = (site: SiteItem, metaKey: boolean) => {
    if (state.settings.openInNewTab || metaKey) {
      window.open(site.url, '_blank', 'noopener');
    } else {
      window.location.href = site.url;
    }
  };

  const openFolder = (folder: FolderItem, originRect: DOMRect | null) => {
    folderClosing = false;
    openFolderState = { folderId: folder.id, originRect };
    renderAll();
  };

  const closeFolderImmediate = () => {
    folderClosing = false;
    openFolderState = null;
    renderAll();
  };

  const flipPage = (dir: -1 | 1, allowCreatePage = false) => {
    updateState((prev) => {
      const nextIdx = prev.currentPage + dir;
      if (nextIdx >= 0 && nextIdx < prev.pages.length) {
        return { ...prev, currentPage: nextIdx };
      }
      if (allowCreatePage && dir === 1 && prev.pages.length < 8) {
        return {
          ...prev,
          pages: [...prev.pages, { id: createUid('page'), items: [] }],
          currentPage: prev.pages.length,
        };
      }
      return prev;
    });
  };

  const commitPageOrder = (nextItems: DesktopItem[], sourcePageIndex?: number) => {
    updateState((prev) => {
      const movedIdSet = new Set(nextItems.map((i) => i.id));
      const pages = prev.pages.map((page, idx) => {
        if (idx === prev.currentPage) {
          return { ...page, items: nextItems };
        }
        if (sourcePageIndex !== undefined && idx === sourcePageIndex) {
          return { ...page, items: page.items.filter((it) => !movedIdSet.has(it.id)) };
        }
        return page;
      });
      return { ...prev, pages };
    });
  };

  const commitFolderOrder = (folderId: string, items: SiteItem[]) => {
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => ({
        ...p,
        items: p.items.map((it) =>
          it.type === 'folder' && it.id === folderId ? { ...it, items } : it,
        ),
      })),
    }));
  };

  const mergeItems = (
    sourceItem: DesktopItem,
    targetId: string,
    source: DragSource,
    sourceFolderId?: string,
    sourcePageIndex?: number,
  ) => {
    if (sourceItem.type !== 'site') return;
    const normalizedSourceSite: SiteItem = { ...sourceItem, size: '1x1' };
    updateState((prev) => {
      const nextPages = prev.pages.map((page, idx) => {
        let pageItems = page.items;
        if (
          source === 'desktop' &&
          (sourcePageIndex === undefined || idx === sourcePageIndex || idx === prev.currentPage)
        ) {
          pageItems = pageItems.filter((it) => it.id !== sourceItem.id);
        } else if (source === 'folder' && sourceFolderId) {
          pageItems = pageItems.map((it) =>
            it.type === 'folder' && it.id === sourceFolderId
              ? { ...it, items: it.items.filter((c) => c.id !== sourceItem.id) }
              : it,
          );
        }

        if (idx === prev.currentPage) {
          pageItems = pageItems.map((it) => {
            if (it.id !== targetId) return it;
            if (it.type === 'folder') {
              if (it.items.some((c) => c.id === normalizedSourceSite.id)) return it;
              return { ...it, items: [...it.items, normalizedSourceSite] };
            }
            const folder: FolderItem = {
              id: createUid('folder'),
              type: 'folder',
              title: '新建文件夹',
              size: '1x1',
              items: [{ ...it, size: '1x1' }, normalizedSourceSite],
            };
            return folder;
          });
        }
        return { ...page, items: pageItems };
      });
      return { ...prev, pages: nextPages };
    });
  };

  const extractFromFolderToDesktop = (folderId: string, site: SiteItem) => {
    const extracted: SiteItem = { ...site, size: '1x1' };
    updateState((prev) => {
      const nextPages = prev.pages.map((page, idx) => {
        let items = page.items.map((it) =>
          it.type === 'folder' && it.id === folderId
            ? { ...it, items: it.items.filter((c) => c.id !== site.id) }
            : it,
        );
        if (idx === prev.currentPage && !items.some((i) => i.id === extracted.id)) {
          items = [...items, extracted];
        }
        return { ...page, items };
      });
      return { ...prev, pages: nextPages };
    });
  };

  const resizeItem = (itemId: string, size: TileSize | FolderSize) => {
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((page) => ({
        ...page,
        items: page.items.map((it) => {
          if (it.id !== itemId) return it;
          if (it.type === 'folder') {
            return { ...it, size: size === '2x2' ? '2x2' : '1x1' };
          }
          return { ...it, size: size as TileSize };
        }),
      })),
    }));
  };

  const deleteDesktopItem = (item: DesktopItem) => {
    const snapshot = state;
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((p, idx) =>
        idx === prev.currentPage ? { ...p, items: p.items.filter((it) => it.id !== item.id) } : p,
      ),
    }));
    toastCtrl.show(`已移除「${item.title}」`, () => {
      state = snapshot;
      scheduleSaveHubState(state);
      renderAll();
    });
  };

  const deleteTarget = (target: ContextMenuTarget) => {
    if (target.kind === 'site' || target.kind === 'folder') {
      deleteDesktopItem(target.kind === 'site' ? target.site : target.folder);
      return;
    }
    if (target.kind === 'folder-item') {
      const snapshot = state;
      updateState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => ({
          ...p,
          items: p.items.map((it) =>
            it.type === 'folder' && it.id === target.folderId
              ? { ...it, items: it.items.filter((c) => c.id !== target.site.id) }
              : it,
          ),
        })),
      }));
      toastCtrl.show(`已移除「${target.site.title}」`, () => {
        state = snapshot;
        scheduleSaveHubState(state);
        renderAll();
      });
    }
  };

  const createEmptyFolder = () => {
    const newFolder: FolderItem = {
      id: createUid('folder'),
      type: 'folder',
      title: '新建文件夹',
      size: '1x1',
      items: [],
    };
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((p, idx) =>
        idx === prev.currentPage ? { ...p, items: [...p.items, newFolder] } : p,
      ),
    }));
  };

  const renameFolder = (folderId: string, nextTitle: string) => {
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => ({
        ...p,
        items: p.items.map((it) =>
          it.type === 'folder' && it.id === folderId ? { ...it, title: nextTitle } : it,
        ),
      })),
    }));
  };

  const dissolveFolder = (folder: FolderItem) => {
    const snapshot = state;
    updateState((prev) => ({
      ...prev,
      pages: prev.pages.map((p, idx) => {
        if (idx !== prev.currentPage) return p;
        const result: DesktopItem[] = [];
        for (const it of p.items) {
          if (it.id === folder.id) {
            result.push(...folder.items.map((c) => ({ ...c, size: '1x1' as const })));
          } else {
            result.push(it);
          }
        }
        return { ...p, items: result };
      }),
    }));
    toastCtrl.show(`已解散「${folder.title}」`, () => {
      state = snapshot;
      scheduleSaveHubState(state);
      renderAll();
    });
  };

  const updateSettings = (patch: Partial<HubSettings>) => {
    updateState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
  };

  const openModal = (target: SiteModalTarget) => {
    modalTarget = target;
    siteModalCtrl.open(target);
  };

  const closeModal = () => {
    modalTarget = null;
    siteModalCtrl.close();
  };

  const saveModalSite = (data: SiteModalSaveData) => {
    if (!modalTarget) return;
    if (!modalTarget.site) {
      const newSite: SiteItem = {
        id: createUid('site'),
        type: 'site',
        title: data.title,
        url: data.url,
        size: data.size,
        iconMode: data.iconMode,
        customIconUrl: data.customIconUrl,
      };
      updateState((prev) => ({
        ...prev,
        pages: prev.pages.map((p, idx) =>
          idx === prev.currentPage ? { ...p, items: [...p.items, newSite] } : p,
        ),
      }));
      closeModal();
      return;
    }

    const editingId = modalTarget.site.id;
    const scope = modalTarget.scope;
    const folderId = modalTarget.folderId;
    updateState((prev) => {
      if (scope === 'folder' && folderId) {
        return {
          ...prev,
          pages: prev.pages.map((p) => ({
            ...p,
            items: p.items.map((it) =>
              it.type === 'folder' && it.id === folderId
                ? {
                    ...it,
                    items: it.items.map((c) =>
                      c.id === editingId
                        ? {
                            ...c,
                            title: data.title,
                            url: data.url,
                            iconMode: data.iconMode,
                            customIconUrl: data.customIconUrl,
                          }
                        : c,
                    ),
                  }
                : it,
            ),
          })),
        };
      }
      return {
        ...prev,
        pages: prev.pages.map((p) => ({
          ...p,
          items: p.items.map((it) =>
            it.type === 'site' && it.id === editingId
              ? {
                  ...it,
                  title: data.title,
                  url: data.url,
                  size: data.size,
                  iconMode: data.iconMode,
                  customIconUrl: data.customIconUrl,
                }
              : it,
          ),
        })),
      };
    });
    closeModal();
  };

  const openContextMenu = (menu: ContextMenuState) => {
    contextMenuCtrl.show(menu);
  };

  const interaction = createDesktopInteraction({
    getPageItems: () => state.pages[state.currentPage]?.items ?? [],
    getMetrics: () => metrics,
    getCurrentPage: () => state.currentPage,
    getEditMode: () => editMode,
    getOpenFolder: findOpenFolder,
    getGridEl: () => desktopGridCtrl.gridEl,
    getFolderCardEl: () => folderOverlayCtrl.cardEl,
    onDragViewChange(nextDrag) {
      const prevDrag = dragView;
      dragView = nextDrag;
      // Only re-render grid/folder when discrete preview properties change, never on ghost mouse move!
      if (
        prevDrag?.item.id !== nextDrag?.item.id ||
        prevDrag?.source !== nextDrag?.source ||
        prevDrag?.mergeTargetId !== nextDrag?.mergeTargetId ||
        prevDrag?.previewOrder !== nextDrag?.previewOrder ||
        prevDrag?.folderPreviewOrder !== nextDrag?.folderPreviewOrder ||
        prevDrag?.edgeHint !== nextDrag?.edgeHint ||
        prevDrag?.landingItemId !== nextDrag?.landingItemId
      ) {
        renderAll();
      }
    },
    onResizePreviewChange(nextPreview) {
      const prevId = resizePreview?.itemId ?? null;
      const nextId = nextPreview?.itemId ?? null;
      resizePreview = nextPreview;
      if (prevId !== nextId) {
        renderAll();
      } else {
        desktopGridCtrl.patchResizePreview(nextPreview);
      }
    },
    onEnterEditMode() {
      editMode = true;
      renderAll();
    },
    onCommitPageOrder: commitPageOrder,
    onCommitFolderOrder: commitFolderOrder,
    onMergeItems: mergeItems,
    onExtractFromFolderToDesktop: extractFromFolderToDesktop,
    onCloseFolder: closeFolderImmediate,
    onResizeItem: (itemId, size) => resizeItem(itemId, size),
    onFlipPage: flipPage,
    onOpenSite: openSite,
    onOpenFolder: (folder, originRect) => openFolder(folder, originRect),
  });

  const topBarCtrl = createTopBar({
    onOpenAddModal: () => openModal({ site: null, scope: 'desktop' }),
    onToggleAppearance: () => {
      appearanceOpen = !appearanceOpen;
      renderAll();
    },
    onToggleEditMode: () => {
      editMode = !editMode;
      renderAll();
    },
    onChangeIconSize: (iconSize) => updateSettings({ iconSize }),
    onCreateEmptyFolder: createEmptyFolder,
    onCycleSearchEngine: (searchEngine) => updateSettings({ searchEngine }),
    onSelectSite: openSite,
    onSelectFolder: (folder) => {
      const tileEl = document.querySelector<HTMLElement>(
        `[data-hub-tile-id="${CSS.escape(folder.id)}"]`,
      );
      openFolder(
        folder,
        tileEl?.getBoundingClientRect() ??
          new DOMRect(window.innerWidth / 2 - 36, window.innerHeight / 2 - 36, 72, 72),
      );
    },
  });

  const desktopGridCtrl = createDesktopGrid({
    onMetricsChange: (m) => {
      metrics = m;
    },
    onSelectPage: (idx) => {
      updateState((prev) => ({ ...prev, currentPage: idx }));
    },
    onAddPage: () => {
      updateState((prev) => ({
        ...prev,
        pages: [...prev.pages, { id: createUid('page'), items: [] }],
        currentPage: prev.pages.length,
      }));
    },
    onFlipPage: flipPage,
    onExitEditMode: () => {
      editMode = false;
      renderAll();
    },
    onStartTilePointerDown: (ev, item, source) => interaction.startTilePointerDown(ev, item, source),
    onStartResizePointerDown: (ev, item, rect) => interaction.startResizePointerDown(ev, item, rect),
    onContextMenuTile: (ev, item) => {
      ev.preventDefault();
      ev.stopPropagation();
      openContextMenu({
        x: ev.clientX,
        y: ev.clientY,
        target:
          item.type === 'folder' ? { kind: 'folder', folder: item } : { kind: 'site', site: item },
      });
    },
    onContextMenuDesktop: (ev) => {
      ev.preventDefault();
      openContextMenu({
        x: ev.clientX,
        y: ev.clientY,
        target: { kind: 'desktop' },
      });
    },
    onDeleteItem: deleteDesktopItem,
    onOpenSite: openSite,
    onOpenFolder: (folder, originRect) => openFolder(folder, originRect),
  });

  const folderOverlayCtrl = createFolderOverlay({
    onCloseStart: () => {
      folderClosing = true;
      stageEl.className = 'hub-stage';
    },
    onCloseComplete: closeFolderImmediate,
    onRenameFolder: renameFolder,
    onRemoveFromFolder: (folderId, siteId) => {
      const currentFolder = findOpenFolder();
      const snapshot = state;
      const removed = currentFolder?.items.find((c) => c.id === siteId);
      updateState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => ({
          ...p,
          items: p.items.map((it) =>
            it.type === 'folder' && it.id === folderId
              ? { ...it, items: it.items.filter((c) => c.id !== siteId) }
              : it,
          ),
        })),
      }));
      if (removed) {
        toastCtrl.show(`已移除「${removed.title}」`, () => {
          state = snapshot;
          scheduleSaveHubState(state);
          renderAll();
        });
      }
    },
    onStartTilePointerDown: (ev, item, source, sourceFolderId) =>
      interaction.startTilePointerDown(ev, item, source, sourceFolderId),
    onContextMenuTile: (ev, site, folderId) => {
      ev.preventDefault();
      ev.stopPropagation();
      openContextMenu({
        x: ev.clientX,
        y: ev.clientY,
        target: { kind: 'folder-item', site, folderId },
      });
    },
  });

  const appearanceCtrl = createAppearancePopover({
    onUpdateSettings: updateSettings,
    onUploadCustomWallpaper: (dataUrl) => {
      void saveWallpaperUrl(dataUrl);
      updateSettings({ wallpaper: 'custom', customWallpaperUrl: dataUrl });
    },
    onExportJson: () => {
      const json = exportHubStateJson(state);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ego-hub-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toastCtrl.show('已导出桌面配置备份');
    },
    onImportJson: (file) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        const parsed = parseImportedHubState(reader.result);
        if (!parsed) {
          toastCtrl.show('配置文件格式无效，未能导入');
          return;
        }
        state = parsed;
        void saveWallpaperUrl(parsed.settings.customWallpaperUrl);
        void saveHubStateNow(parsed);
        renderAll();
        toastCtrl.show('已恢复导入的桌面配置');
      };
      reader.readAsText(file);
    },
    onResetDefaults: () => {
      const fresh = createDefaultState();
      state = fresh;
      void saveWallpaperUrl(undefined);
      void saveHubStateNow(fresh);
      editMode = false;
      appearanceOpen = false;
      renderAll();
      toastCtrl.show('已恢复默认桌面布局');
    },
    onClose: () => {
      appearanceOpen = false;
      renderAll();
    },
  });

  const siteModalCtrl = createSiteModal({
    onClose: closeModal,
    onSave: saveModalSite,
  });

  const contextMenuCtrl = createContextMenu({
    onClose: () => contextMenuCtrl.hide(),
    onOpenSite: (site, forceNewTab) => openSite(site, forceNewTab),
    onEditSite: (site, scope, folderId) => openModal({ site, scope, folderId }),
    onResizeItem: resizeItem,
    onRefreshFavicon: (site) => {
      void resolveFavicon(site.url, { forceRefresh: true }).then(() => {
        toastCtrl.show(`已刷新「${site.title}」图标`);
      });
    },
    onOpenFolder: (folder) => {
      const el = document.querySelector<HTMLElement>(
        `[data-hub-tile-id="${CSS.escape(folder.id)}"]`,
      );
      openFolder(folder, el?.getBoundingClientRect() ?? null);
    },
    onDissolveFolder: dissolveFolder,
    onExtractFromFolder: extractFromFolderToDesktop,
    onDeleteTarget: deleteTarget,
    onAddSite: () => openModal({ site: null, scope: 'desktop' }),
    onCreateFolder: createEmptyFolder,
    onToggleEditMode: () => {
      editMode = !editMode;
      renderAll();
    },
    onOpenAppearance: () => {
      appearanceOpen = true;
      renderAll();
    },
  });

  stageEl.append(topBarCtrl.headerEl, topBarCtrl.toolbarWrapEl, desktopGridCtrl.el);
  shellEl.append(
    wallpaperCtrl.el,
    stageEl,
    folderOverlayCtrl.mountEl,
    interaction.ghostMountEl,
    appearanceCtrl.mountEl,
    siteModalCtrl.mountEl,
    contextMenuCtrl.mountEl,
    toastCtrl.mountEl,
  );

  // Render synchronously on Frame 0 before authoritative storage round-trip!
  renderAll();
  rootEl.replaceChildren(shellEl);

  // Authoritative background reconciliation (1 IPC, zero write-on-load)
  void loadAuthoritativeHubData().then((auth) => {
    const authJson = JSON.stringify(auth.state);
    if (!warmState || authJson !== warmStateJson) {
      state = auth.state;
      renderAll();
    }
  });

  const unsubStorage = subscribeStorageChanges((nextState) => {
    state = nextState;
    renderAll();
  });

  // Global keyboard shortcuts (Escape priority: ContextMenu -> SiteModal -> AppearancePopover -> FolderOverlay -> EditMode)
  const onKeyDown = (ev: KeyboardEvent) => {
    const target = ev.target as HTMLElement | null;
    const isTyping =
      target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;

    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
      ev.preventDefault();
      topBarCtrl.focusSearch();
      return;
    }
    if (!isTyping && ev.key === '/') {
      ev.preventDefault();
      topBarCtrl.focusSearch();
      return;
    }
    if (ev.key === 'Escape') {
      if (contextMenuCtrl.isOpen()) {
        contextMenuCtrl.hide();
      } else if (siteModalCtrl.isOpen()) {
        closeModal();
      } else if (appearanceOpen) {
        appearanceOpen = false;
        renderAll();
      } else if (folderOverlayCtrl.isOpen()) {
        if (folderOverlayCtrl.isEditingTitle()) {
          folderOverlayCtrl.cancelTitleEdit();
        } else {
          folderOverlayCtrl.triggerClose();
        }
      } else if (editMode) {
        editMode = false;
        renderAll();
      }
      return;
    }
    if (!isTyping && !siteModalCtrl.isOpen() && !folderOverlayCtrl.isOpen() && state.pages.length > 1) {
      if (ev.key === 'ArrowLeft') flipPage(-1, false);
      if (ev.key === 'ArrowRight') flipPage(1, false);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  window.addEventListener(
    'pagehide',
    () => {
      window.removeEventListener('keydown', onKeyDown);
      unsubStorage();
      wallpaperCtrl.destroy();
      topBarCtrl.destroy();
      desktopGridCtrl.destroy();
      folderOverlayCtrl.destroy();
      interaction.destroy();
      contextMenuCtrl.destroy();
      toastCtrl.destroy();
    },
    { once: true },
  );
}

bootEgoHub();
