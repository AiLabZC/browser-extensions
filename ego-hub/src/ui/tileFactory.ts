import type { DesktopItem, FolderItem, SiteItem } from '../types/hub.ts';
import { createIcon } from '../utils/icons.ts';
import { createFaviconEl, type FaviconHandle } from './faviconEl.ts';

export interface TileSurfaceOpts {
  item: DesktopItem;
  iconSize: number;
  cornerRadius: number;
  showLabel: boolean;
  labelMaxWidth?: number;
  editMode: boolean;
  isGhost?: boolean;
}

export interface TileSurfaceHandle {
  el: HTMLDivElement;
  getItem(): DesktopItem;
  update(next: TileSurfaceOpts): void;
  destroy(): void;
}

export function createTileSurface(initial: TileSurfaceOpts): TileSurfaceHandle {
  const surfaceEl = document.createElement('div');
  surfaceEl.className = 'tile-surface';
  surfaceEl.style.width = '100%';
  surfaceEl.style.height = '100%';

  let opts: TileSurfaceOpts = initial;
  let structureKey = '';
  let primaryFavicon: FaviconHandle | null = null;
  let folderFavicons: FaviconHandle[] = [];
  let labelEl: HTMLSpanElement | null = null;
  let widgetTitleEl: HTMLDivElement | null = null;
  let iconWellEl: HTMLDivElement | null = null;
  let squircleBoxEl: HTMLDivElement | null = null;
  let widgetCardEl: HTMLDivElement | null = null;
  let folderBodyEl: HTMLDivElement | null = null;
  let deleteBtnEl: HTMLButtonElement | null = null;
  let resizeHandleEl: HTMLDivElement | null = null;

  const disposeFavicons = () => {
    if (primaryFavicon) {
      primaryFavicon.destroy();
      primaryFavicon = null;
    }
    for (const fh of folderFavicons) {
      fh.destroy();
    }
    folderFavicons = [];
  };

  const getStructureKey = (o: TileSurfaceOpts): string => {
    if (o.item.type === 'site') {
      return `site:${o.item.size}`;
    }
    return `folder:${o.item.size}`;
  };

  const ensureDeleteBtn = (title: string, isFolder: boolean) => {
    if (opts.editMode && !opts.isGhost) {
      if (!deleteBtnEl) {
        deleteBtnEl = document.createElement('button');
        deleteBtnEl.type = 'button';
        deleteBtnEl.className = 'tile-delete-btn';
        deleteBtnEl.dataset.noDrag = 'true';
        deleteBtnEl.appendChild(
          createIcon('x', { size: isFolder ? 13 : 12, strokeWidth: isFolder ? 2.6 : 2.4 }),
        );
      }
      deleteBtnEl.setAttribute('aria-label', `移除 ${title}`);
      if (deleteBtnEl.parentNode !== surfaceEl) {
        surfaceEl.appendChild(deleteBtnEl);
      }
    } else if (deleteBtnEl && deleteBtnEl.parentNode === surfaceEl) {
      surfaceEl.removeChild(deleteBtnEl);
    }
  };

  const ensureResizeHandle = (isFolder: boolean) => {
    if (!opts.isGhost) {
      if (!resizeHandleEl) {
        resizeHandleEl = document.createElement('div');
        resizeHandleEl.className = 'tile-resize-handle';
        resizeHandleEl.dataset.resizeHandle = 'true';
        const arc = document.createElement('span');
        arc.className = 'tile-resize-arc';
        resizeHandleEl.appendChild(arc);
      }
      if (isFolder) {
        resizeHandleEl.title = '拖拽右下角切换 1×1 / 2×2 文件夹';
      } else {
        resizeHandleEl.removeAttribute('title');
      }
      if (resizeHandleEl.parentNode !== surfaceEl) {
        surfaceEl.appendChild(resizeHandleEl);
      }
    } else if (resizeHandleEl && resizeHandleEl.parentNode === surfaceEl) {
      surfaceEl.removeChild(resizeHandleEl);
    }
  };

  const syncFloatingLabel = (
    title: string,
    defaultMaxW: number,
  ) => {
    if (opts.showLabel && !opts.isGhost) {
      if (!labelEl) {
        labelEl = document.createElement('span');
        labelEl.className = 'tile-floating-label';
      }
      if (labelEl.textContent !== title) labelEl.textContent = title;
      labelEl.style.setProperty('--label-max-w', `${opts.labelMaxWidth ?? defaultMaxW}px`);
      labelEl.style.setProperty('--label-font-size', `${opts.iconSize >= 86 ? 13 : 12}px`);
      if (labelEl.parentNode !== surfaceEl) {
        const beforeNode = deleteBtnEl?.parentNode === surfaceEl ? deleteBtnEl : resizeHandleEl?.parentNode === surfaceEl ? resizeHandleEl : null;
        surfaceEl.insertBefore(labelEl, beforeNode);
      }
    } else if (labelEl && labelEl.parentNode === surfaceEl) {
      surfaceEl.removeChild(labelEl);
    }
  };

  const renderFolderChildren = (folder: FolderItem) => {
    if (!folderBodyEl) return;
    const isBig = folder.size === '2x2';

    if (!isBig) {
      const slice = folder.items.slice(0, 9);
      const cellCount = folderBodyEl.childElementCount;
      if (cellCount === slice.length && folderFavicons.length === slice.length) {
        for (let i = 0; i < slice.length; i += 1) {
          const child = slice[i];
          folderFavicons[i].update({
            url: child.url,
            title: child.title,
            customIconUrl: child.customIconUrl,
            iconMode: child.iconMode,
            fontSize: 10,
            compact: true,
          });
        }
        return;
      }

      for (const fh of folderFavicons) fh.destroy();
      folderFavicons = [];
      folderBodyEl.textContent = '';

      for (const child of slice) {
        const cell = document.createElement('div');
        cell.className = 'folder-mini-cell';
        const fh = createFaviconEl({
          url: child.url,
          title: child.title,
          customIconUrl: child.customIconUrl,
          iconMode: child.iconMode,
          fontSize: 10,
          compact: true,
        });
        folderFavicons.push(fh);
        cell.appendChild(fh.el);
        folderBodyEl.appendChild(cell);
      }
      return;
    }

    // 2x2 big folder layout
    for (const fh of folderFavicons) fh.destroy();
    folderFavicons = [];
    folderBodyEl.textContent = '';

    const bigCount = Math.min(3, folder.items.length);
    for (let i = 0; i < bigCount; i += 1) {
      const child = folder.items[i];
      const slotBtn = document.createElement('button');
      slotBtn.type = 'button';
      slotBtn.className = 'folder-big-slot';
      slotBtn.dataset.noDrag = 'true';
      slotBtn.dataset.folderBigIdx = String(i);
      slotBtn.title = child.title;
      const fh = createFaviconEl({
        url: child.url,
        title: child.title,
        customIconUrl: child.customIconUrl,
        iconMode: child.iconMode,
        fontSize: Math.round(opts.iconSize * 0.34),
      });
      folderFavicons.push(fh);
      slotBtn.appendChild(fh.el);
      folderBodyEl.appendChild(slotBtn);
    }

    if (folder.items.length === 4) {
      const child = folder.items[3];
      const slotBtn = document.createElement('button');
      slotBtn.type = 'button';
      slotBtn.className = 'folder-big-slot';
      slotBtn.dataset.noDrag = 'true';
      slotBtn.dataset.folderBigIdx = '3';
      slotBtn.title = child.title;
      const fh = createFaviconEl({
        url: child.url,
        title: child.title,
        customIconUrl: child.customIconUrl,
        iconMode: child.iconMode,
        fontSize: Math.round(opts.iconSize * 0.34),
      });
      folderFavicons.push(fh);
      slotBtn.appendChild(fh.el);
      folderBodyEl.appendChild(slotBtn);
    } else if (folder.items.length > 4) {
      const subBtn = document.createElement('button');
      subBtn.type = 'button';
      subBtn.className = 'folder-subcluster';
      subBtn.dataset.noDrag = 'true';
      subBtn.dataset.folderSubcluster = 'true';
      subBtn.title = `展开 ${folder.title} (${folder.items.length})`;
      for (const child of folder.items.slice(3, 7)) {
        const cell = document.createElement('div');
        cell.className = 'folder-mini-cell';
        const fh = createFaviconEl({
          url: child.url,
          title: child.title,
          customIconUrl: child.customIconUrl,
          iconMode: child.iconMode,
          fontSize: 9,
          compact: true,
        });
        folderFavicons.push(fh);
        cell.appendChild(fh.el);
        subBtn.appendChild(cell);
      }
      folderBodyEl.appendChild(subBtn);
    }
  };

  let lastFolderRenderSig = '';

  const buildOrPatch = (next: TileSurfaceOpts) => {
    opts = next;
    const item = opts.item;
    const isFolder = item.type === 'folder';
    const isBigFolder = isFolder && item.size === '2x2';

    surfaceEl.style.cursor = opts.editMode ? 'grab' : 'pointer';
    surfaceEl.style.setProperty(
      '--tile-radius',
      `${isBigFolder ? Math.max(22, opts.cornerRadius + 6) : opts.cornerRadius}px`,
    );

    const nextStruct = getStructureKey(opts);
    if (nextStruct !== structureKey) {
      structureKey = nextStruct;
      lastFolderRenderSig = '';
      disposeFavicons();
      surfaceEl.textContent = '';
      labelEl = null;
      widgetTitleEl = null;
      iconWellEl = null;
      squircleBoxEl = null;
      widgetCardEl = null;
      folderBodyEl = null;

      if (item.type === 'site') {
        if (item.size === '1x1') {
          squircleBoxEl = document.createElement('div');
          squircleBoxEl.className = 'site-squircle-box';
          primaryFavicon = createFaviconEl({
            url: item.url,
            title: item.title,
            customIconUrl: item.customIconUrl,
            iconMode: item.iconMode,
            fontSize: Math.round(opts.iconSize * 0.36),
          });
          squircleBoxEl.appendChild(primaryFavicon.el);
          surfaceEl.appendChild(squircleBoxEl);
        } else {
          widgetCardEl = document.createElement('div');
          widgetCardEl.className = `site-widget-card is-${item.size}`;
          widgetCardEl.style.setProperty('--tile-radius', item.size === '2x2' ? '18px' : '15px');
          iconWellEl = document.createElement('div');
          iconWellEl.className = 'widget-icon-well';
          const metaEl = document.createElement('div');
          metaEl.className = 'widget-meta';
          if (item.size === '1x2') metaEl.style.width = '100%';
          widgetTitleEl = document.createElement('div');
          widgetTitleEl.className = 'widget-title';
          if (item.size === '2x2') widgetTitleEl.style.fontSize = '15.5px';
          metaEl.appendChild(widgetTitleEl);
          primaryFavicon = createFaviconEl({
            url: item.url,
            title: item.title,
            customIconUrl: item.customIconUrl,
            iconMode: item.iconMode,
            fontSize: 22,
          });
          iconWellEl.appendChild(primaryFavicon.el);
          widgetCardEl.append(iconWellEl, metaEl);
          surfaceEl.appendChild(widgetCardEl);
        }
      } else {
        folderBodyEl = document.createElement('div');
        folderBodyEl.className = isBigFolder ? 'folder-big-card' : 'folder-squircle';
        surfaceEl.appendChild(folderBodyEl);
      }
    }

    if (item.type === 'site') {
      const site = item as SiteItem;
      if (site.size === '1x1') {
        squircleBoxEl?.style.setProperty('--tile-radius', `${opts.cornerRadius}px`);
        primaryFavicon?.update({
          url: site.url,
          title: site.title,
          customIconUrl: site.customIconUrl,
          iconMode: site.iconMode,
          fontSize: Math.round(opts.iconSize * 0.36),
        });
        syncFloatingLabel(site.title, opts.iconSize + 24);
      } else {
        const innerIcon =
          site.size === '2x1'
            ? Math.round(Math.min(opts.iconSize * 0.64, 54))
            : site.size === '1x2'
              ? Math.round(Math.min(opts.iconSize * 0.68, 60))
              : Math.round(Math.min(opts.iconSize * 1.0, 88));
        if (iconWellEl) {
          iconWellEl.style.width = `${innerIcon}px`;
          iconWellEl.style.height = `${innerIcon}px`;
          iconWellEl.style.borderRadius = `${Math.round(innerIcon * 0.22)}px`;
        }
        primaryFavicon?.update({
          url: site.url,
          title: site.title,
          customIconUrl: site.customIconUrl,
          iconMode: site.iconMode,
          fontSize: Math.round(innerIcon * (site.size === '2x2' ? 0.42 : 0.4)),
        });
        if (widgetTitleEl && widgetTitleEl.textContent !== site.title) {
          widgetTitleEl.textContent = site.title;
        }
      }
    } else {
      const folder = item as FolderItem;
      const folderSig = `${folder.size}|${opts.iconSize}|${folder.title}|${folder.items
        .slice(0, 9)
        .map((c) => `${c.id}:${c.url}:${c.title}:${c.customIconUrl ?? ''}:${c.iconMode ?? 'auto'}`)
        .join(',')}|len:${folder.items.length}`;
      if (folderSig !== lastFolderRenderSig) {
        lastFolderRenderSig = folderSig;
        renderFolderChildren(folder);
      }
      syncFloatingLabel(folder.title, isBigFolder ? opts.iconSize * 2 + 24 : opts.iconSize + 24);
    }

    ensureDeleteBtn(item.title, isFolder);
    ensureResizeHandle(isFolder);
  };

  buildOrPatch(initial);

  return {
    el: surfaceEl,
    getItem: () => opts.item,
    update: buildOrPatch,
    destroy() {
      disposeFavicons();
    },
  };
}
