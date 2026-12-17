import { WALLPAPERS } from '../data/defaults.ts';
import { clamp } from '../motion/spring.ts';
import type {
  FolderItem,
  FolderSize,
  GridDensity,
  HubSettings,
  IconCandidate,
  IconMode,
  SiteItem,
  TileSize,
} from '../types/hub.ts';
import { normalizeUrl, resolveFavicon, suggestTitleFromUrl } from '../utils/favicon.ts';
import { createIcon } from '../utils/icons.ts';
import { createFaviconEl, type FaviconHandle } from './faviconEl.ts';

// ---------------------------------------------------------------------------
// ToastBar
// ---------------------------------------------------------------------------

export interface ToastController {
  mountEl: HTMLDivElement;
  show(message: string, onUndo?: () => void): void;
  hide(): void;
  destroy(): void;
}

export function createToastController(): ToastController {
  const mountEl = document.createElement('div');
  let pillEl: HTMLDivElement | null = null;
  let timer: number | null = null;

  const hide = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (pillEl && pillEl.parentNode === mountEl) {
      mountEl.removeChild(pillEl);
    }
    pillEl = null;
  };

  return {
    mountEl,
    show(message: string, onUndo?: () => void) {
      hide();
      const pill = document.createElement('div');
      pill.className = 'toast-pill';
      pill.setAttribute('role', 'status');
      pill.setAttribute('aria-live', 'polite');

      const span = document.createElement('span');
      span.textContent = message;
      pill.appendChild(span);

      if (onUndo) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'toast-undo-btn';
        undoBtn.textContent = '撤销';
        undoBtn.addEventListener('click', () => {
          hide();
          onUndo();
        });
        pill.appendChild(undoBtn);
      }

      pillEl = pill;
      mountEl.appendChild(pill);
      timer = window.setTimeout(() => {
        timer = null;
        hide();
      }, 5000);
    },
    hide,
    destroy: hide,
  };
}

// ---------------------------------------------------------------------------
// AppearancePopover (with canvas downscaled wallpaper upload)
// ---------------------------------------------------------------------------

async function compressWallpaperFile(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = objectUrl;
    });

    const maxSide = 2560;
    const natMax = Math.max(1, img.naturalWidth, img.naturalHeight);
    const scale = Math.min(1, maxSide / natMax);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, w, h);
      const webp = canvas.toDataURL('image/webp', 0.85);
      if (webp.startsWith('data:image/webp')) {
        return webp;
      }
      return canvas.toDataURL('image/jpeg', 0.85);
    }
  } catch {
    // Fall back to raw FileReader when image cannot be canvas-rasterized.
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('read failed'));
      }
    };
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

const DENSITIES: Array<{ value: GridDensity; label: string }> = [
  { value: 'compact', label: '紧凑' },
  { value: 'balanced', label: '均衡' },
  { value: 'airy', label: '宽松' },
];

export interface AppearancePopoverCallbacks {
  onUpdateSettings(patch: Partial<HubSettings>): void;
  onUploadCustomWallpaper(dataUrl: string): void;
  onExportJson(): void;
  onImportJson(file: File): void;
  onResetDefaults(): void;
  onClose(): void;
}

export interface AppearancePopoverController {
  mountEl: HTMLDivElement;
  render(open: boolean, settings: HubSettings): void;
}

export function createAppearancePopover(
  callbacks: AppearancePopoverCallbacks,
): AppearancePopoverController {
  const mountEl = document.createElement('div');
  let popoverEl: HTMLDivElement | null = null;
  let confirmReset = false;

  // Dynamic node refs for in-place updates
  let iconSizeReadoutEl: HTMLSpanElement;
  let iconSizeRangeEl: HTMLInputElement;
  let densityBtns = new Map<GridDensity, HTMLButtonElement>();
  let wallpaperBtns = new Map<string, { btn: HTMLButtonElement; surface: string }>();
  let customFieldsWrap: HTMLDivElement;
  let blurReadoutEl: HTMLSpanElement;
  let blurRangeEl: HTMLInputElement;
  let dimReadoutEl: HTMLSpanElement;
  let dimRangeEl: HTMLInputElement;
  let togglePills = new Map<'showLabels' | 'showClock' | 'showSearch' | 'openInNewTab', HTMLButtonElement>();
  let resetBtnEl: HTMLButtonElement;
  let resetSpanEl: HTMLSpanElement;
  let checkNodes = new Map<string, HTMLSpanElement>();
  let activeSettings: HubSettings | null = null;

  const ensurePopoverBuilt = () => {
    if (popoverEl) return popoverEl;

    const root = document.createElement('div');
    root.className = 'appearance-popover';
    root.dataset.testid = 'appearance-popover';

    // Header
    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('h3');
    title.className = 'panel-title';
    title.textContent = '外观';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-close-btn';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.appendChild(createIcon('x', { size: 16 }));
    closeBtn.addEventListener('click', () => callbacks.onClose());
    header.append(title, closeBtn);
    root.appendChild(header);

    // Icon size slider
    const iconGroup = document.createElement('div');
    iconGroup.className = 'field-group';
    const iconLabel = document.createElement('div');
    iconLabel.className = 'field-label';
    const iconLabelLeft = document.createElement('span');
    iconLabelLeft.textContent = '图标大小';
    iconSizeReadoutEl = document.createElement('span');
    iconSizeReadoutEl.style.cssText = 'color:var(--text-primary);font-variant-numeric:tabular-nums';
    iconLabel.append(iconLabelLeft, iconSizeReadoutEl);
    iconSizeRangeEl = document.createElement('input');
    iconSizeRangeEl.type = 'range';
    iconSizeRangeEl.className = 'hub-range';
    iconSizeRangeEl.min = '52';
    iconSizeRangeEl.max = '108';
    iconSizeRangeEl.step = '1';
    iconSizeRangeEl.dataset.testid = 'appearance-icon-size-slider';
    iconSizeRangeEl.style.width = '100%';
    iconSizeRangeEl.addEventListener('input', () => {
      const val = Number(iconSizeRangeEl.value);
      iconSizeReadoutEl.textContent = `${val}px`;
      callbacks.onUpdateSettings({ iconSize: val });
    });
    iconGroup.append(iconLabel, iconSizeRangeEl);
    root.appendChild(iconGroup);

    // Grid density
    const densityGroup = document.createElement('div');
    densityGroup.className = 'field-group';
    const densityLabel = document.createElement('div');
    densityLabel.className = 'field-label';
    const densityText = document.createElement('span');
    densityText.textContent = '间距';
    densityLabel.appendChild(densityText);
    const densitySeg = document.createElement('div');
    densitySeg.className = 'segmented-group';
    for (const d of DENSITIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = d.label;
      btn.addEventListener('click', () => callbacks.onUpdateSettings({ gridDensity: d.value }));
      densityBtns.set(d.value, btn);
      densitySeg.appendChild(btn);
    }
    densityGroup.append(densityLabel, densitySeg);
    root.appendChild(densityGroup);

    // Theme & custom wallpaper
    const themeGroup = document.createElement('div');
    themeGroup.className = 'field-group';
    const themeLabel = document.createElement('div');
    themeLabel.className = 'field-label';
    const themeText = document.createElement('span');
    themeText.textContent = '主题';
    const pickWpBtn = document.createElement('button');
    pickWpBtn.type = 'button';
    pickWpBtn.style.cssText =
      'border:none;background:transparent;color:var(--accent);font-size:12px;padding:0';
    pickWpBtn.textContent = '图片';
    const wpFileInput = document.createElement('input');
    wpFileInput.type = 'file';
    wpFileInput.accept = 'image/*';
    wpFileInput.style.display = 'none';
    pickWpBtn.addEventListener('click', () => wpFileInput.click());
    wpFileInput.addEventListener('change', () => {
      const file = wpFileInput.files?.[0];
      wpFileInput.value = '';
      if (!file) return;
      void compressWallpaperFile(file).then((dataUrl) => {
        callbacks.onUploadCustomWallpaper(dataUrl);
      });
    });
    themeLabel.append(themeText, pickWpBtn, wpFileInput);

    const wpGrid = document.createElement('div');
    wpGrid.className = 'wallpaper-grid';
    for (const wp of WALLPAPERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wallpaper-swatch';
      btn.title = wp.name;
      btn.dataset.testid = `wallpaper-${wp.id}`;
      btn.style.background = `linear-gradient(135deg, ${wp.swatches[0]} 62%, ${wp.swatches[1]} 100%)`;
      btn.addEventListener('click', () => callbacks.onUpdateSettings({ wallpaper: wp.id }));

      const checkWrap = document.createElement('span');
      checkWrap.style.cssText = `position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:${
        wp.surface === 'light' ? '#21201c' : '#eeeeec'
      }`;
      checkWrap.appendChild(createIcon('check', { size: 14, strokeWidth: 2.4 }));
      btn.appendChild(checkWrap);
      checkNodes.set(wp.id, checkWrap);
      wallpaperBtns.set(wp.id, { btn, surface: wp.surface });
      wpGrid.appendChild(btn);
    }
    themeGroup.append(themeLabel, wpGrid);
    root.appendChild(themeGroup);

    // Custom wallpaper blur + dim
    customFieldsWrap = document.createElement('div');

    const blurGroup = document.createElement('div');
    blurGroup.className = 'field-group';
    const blurLabel = document.createElement('div');
    blurLabel.className = 'field-label';
    const blurLeft = document.createElement('span');
    blurLeft.textContent = '模糊';
    blurReadoutEl = document.createElement('span');
    blurLabel.append(blurLeft, blurReadoutEl);
    blurRangeEl = document.createElement('input');
    blurRangeEl.type = 'range';
    blurRangeEl.className = 'hub-range';
    blurRangeEl.min = '0';
    blurRangeEl.max = '24';
    blurRangeEl.step = '1';
    blurRangeEl.style.width = '100%';
    blurRangeEl.addEventListener('input', () => {
      const val = Number(blurRangeEl.value);
      blurReadoutEl.textContent = `${val}px`;
      callbacks.onUpdateSettings({ wallpaperBlur: val });
    });
    blurGroup.append(blurLabel, blurRangeEl);

    const dimGroup = document.createElement('div');
    dimGroup.className = 'field-group';
    const dimLabel = document.createElement('div');
    dimLabel.className = 'field-label';
    const dimLeft = document.createElement('span');
    dimLeft.textContent = '压暗';
    dimReadoutEl = document.createElement('span');
    dimLabel.append(dimLeft, dimReadoutEl);
    dimRangeEl = document.createElement('input');
    dimRangeEl.type = 'range';
    dimRangeEl.className = 'hub-range';
    dimRangeEl.min = '0';
    dimRangeEl.max = '55';
    dimRangeEl.step = '1';
    dimRangeEl.style.width = '100%';
    dimRangeEl.addEventListener('input', () => {
      const val = Number(dimRangeEl.value);
      dimReadoutEl.textContent = `${val}%`;
      callbacks.onUpdateSettings({ wallpaperDim: val });
    });
    dimGroup.append(dimLabel, dimRangeEl);
    customFieldsWrap.append(blurGroup, dimGroup);
    root.appendChild(customFieldsWrap);

    const divider1 = document.createElement('div');
    divider1.className = 'menu-divider';
    root.appendChild(divider1);

    // Switches
    const toggleDefs: Array<{
      key: 'showLabels' | 'showClock' | 'showSearch' | 'openInNewTab';
      label: string;
    }> = [
      { key: 'showLabels', label: '显示名称' },
      { key: 'showClock', label: '时钟' },
      { key: 'showSearch', label: '搜索栏' },
      { key: 'openInNewTab', label: '新标签打开' },
    ];
    for (const def of toggleDefs) {
      const row = document.createElement('div');
      row.className = 'toggle-row';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = def.label;
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'switch-pill';
      const knob = document.createElement('span');
      knob.className = 'switch-knob';
      pill.appendChild(knob);
      pill.addEventListener('click', () => {
        if (!activeSettings) return;
        callbacks.onUpdateSettings({ [def.key]: !activeSettings[def.key] });
      });
      togglePills.set(def.key, pill);
      row.append(labelSpan, pill);
      root.appendChild(row);
    }

    const divider2 = document.createElement('div');
    divider2.className = 'menu-divider';
    divider2.style.margin = '10px 0';
    root.appendChild(divider2);

    // Backup & reset footer
    const footer = document.createElement('div');
    footer.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'pill-btn';
    exportBtn.style.background = 'var(--control-bg)';
    exportBtn.append(createIcon('download', { size: 13 }));
    const exportSpan = document.createElement('span');
    exportSpan.textContent = '导出';
    exportBtn.appendChild(exportSpan);
    exportBtn.addEventListener('click', () => callbacks.onExportJson());

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'pill-btn';
    importBtn.style.background = 'var(--control-bg)';
    importBtn.append(createIcon('upload', { size: 13 }));
    const importSpan = document.createElement('span');
    importSpan.textContent = '导入';
    importBtn.appendChild(importSpan);

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = 'application/json';
    importInput.style.display = 'none';
    importBtn.addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', () => {
      const f = importInput.files?.[0];
      importInput.value = '';
      if (f) callbacks.onImportJson(f);
    });

    resetBtnEl = document.createElement('button');
    resetBtnEl.type = 'button';
    resetBtnEl.className = 'pill-btn';
    resetBtnEl.style.cssText = 'background:var(--control-bg);margin-left:auto';
    resetBtnEl.appendChild(createIcon('rotate-ccw', { size: 13 }));
    resetSpanEl = document.createElement('span');
    resetSpanEl.textContent = '重置';
    resetBtnEl.appendChild(resetSpanEl);
    resetBtnEl.addEventListener('click', () => {
      if (!confirmReset) {
        confirmReset = true;
        syncResetAppearance();
        return;
      }
      confirmReset = false;
      syncResetAppearance();
      callbacks.onResetDefaults();
    });

    footer.append(exportBtn, importBtn, importInput, resetBtnEl);
    root.appendChild(footer);

    popoverEl = root;
    return root;
  };

  const syncResetAppearance = () => {
    if (!popoverEl) return;
    resetBtnEl.style.background = confirmReset ? 'var(--danger)' : 'var(--control-bg)';
    resetBtnEl.style.color = confirmReset ? 'var(--accent-ink)' : '';
    resetSpanEl.textContent = confirmReset ? '确认' : '重置';
  };

  return {
    mountEl,
    render(open: boolean, settings: HubSettings) {
      activeSettings = settings;
      if (!open) {
        confirmReset = false;
        if (popoverEl && popoverEl.parentNode === mountEl) {
          mountEl.removeChild(popoverEl);
        }
        return;
      }

      const el = ensurePopoverBuilt();
      iconSizeReadoutEl.textContent = `${settings.iconSize}px`;
      const iconSizeStr = String(settings.iconSize);
      if (iconSizeRangeEl.value !== iconSizeStr) iconSizeRangeEl.value = iconSizeStr;

      for (const [val, btn] of densityBtns) {
        btn.classList.toggle('is-active', settings.gridDensity === val);
      }

      for (const [id, info] of wallpaperBtns) {
        const active = settings.wallpaper === id;
        info.btn.classList.toggle('is-active', active);
        const check = checkNodes.get(id);
        if (check) check.style.display = active ? 'flex' : 'none';
      }

      const isCustom = settings.wallpaper === 'custom';
      customFieldsWrap.style.display = isCustom ? '' : 'none';
      if (isCustom) {
        blurReadoutEl.textContent = `${settings.wallpaperBlur}px`;
        blurRangeEl.value = String(settings.wallpaperBlur);
        dimReadoutEl.textContent = `${settings.wallpaperDim}%`;
        dimRangeEl.value = String(settings.wallpaperDim);
      }

      for (const [key, pill] of togglePills) {
        pill.classList.toggle('is-on', Boolean(settings[key]));
      }
      syncResetAppearance();

      if (el.parentNode !== mountEl) {
        mountEl.appendChild(el);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// SiteModal
// ---------------------------------------------------------------------------

export interface SiteModalSaveData {
  title: string;
  url: string;
  size: TileSize;
  iconMode: IconMode;
  customIconUrl?: string;
}

export interface SiteModalTarget {
  site: SiteItem | null;
  scope: 'desktop' | 'folder';
  folderId?: string;
}

export interface SiteModalCallbacks {
  onClose(): void;
  onSave(data: SiteModalSaveData): void;
}

export interface SiteModalController {
  mountEl: HTMLDivElement;
  open(target: SiteModalTarget): void;
  close(): void;
  isOpen(): boolean;
}

const ICON_MODES: Array<{ value: IconMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'full', label: '铺满' },
  { value: 'light-plate', label: '浅底' },
  { value: 'dark-plate', label: '深底' },
  { value: 'monogram', label: '字标' },
];

const TILE_SIZES: Array<{ value: TileSize; label: string }> = [
  { value: '1x1', label: '1×1' },
  { value: '2x1', label: '2×1' },
  { value: '1x2', label: '1×2' },
  { value: '2x2', label: '2×2' },
];

export function createSiteModal(callbacks: SiteModalCallbacks): SiteModalController {
  const mountEl = document.createElement('div');
  let backdropEl: HTMLDivElement | null = null;
  let favHandle: FaviconHandle | null = null;
  let resolveDebounceTimer: number | null = null;
  let resolveGeneration = 0;

  let urlInputVal = '';
  let titleInputVal = '';
  let titleManuallyEdited = false;
  let sizeVal: TileSize = '1x1';
  let iconModeVal: IconMode = 'auto';
  let customIconVal = '';
  let candidates: IconCandidate[] = [];
  let candidateIdx = 0;
  let resolvingIcon = false;
  let errorMsg = '';

  const disposeBackdrop = () => {
    if (resolveDebounceTimer !== null) {
      window.clearTimeout(resolveDebounceTimer);
      resolveDebounceTimer = null;
    }
    resolveGeneration += 1;
    if (favHandle) {
      favHandle.destroy();
      favHandle = null;
    }
    if (backdropEl && backdropEl.parentNode === mountEl) {
      mountEl.removeChild(backdropEl);
    }
    backdropEl = null;
  };

  return {
    mountEl,
    isOpen: () => Boolean(backdropEl),
    close: disposeBackdrop,
    open(target: SiteModalTarget) {
      disposeBackdrop();

      const initialSite = target.site;
      const allowSizePicker = target.scope === 'desktop';

      urlInputVal = initialSite?.url ?? '';
      titleInputVal = initialSite?.title ?? '';
      titleManuallyEdited = Boolean(initialSite);
      sizeVal = initialSite?.size ?? '1x1';
      iconModeVal = initialSite?.iconMode ?? 'auto';
      customIconVal = initialSite?.customIconUrl ?? '';
      candidates = [];
      candidateIdx = 0;
      resolvingIcon = false;
      errorMsg = '';

      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) callbacks.onClose();
      });

      const card = document.createElement('div');
      card.className = 'modal-card';
      card.dataset.testid = 'site-modal';

      // Header
      const header = document.createElement('div');
      header.className = 'panel-header';
      const titleH2 = document.createElement('h2');
      titleH2.className = 'panel-title';
      titleH2.textContent = initialSite ? '编辑网站' : '添加网站';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'icon-close-btn';
      closeBtn.setAttribute('aria-label', '关闭');
      closeBtn.appendChild(createIcon('x', { size: 16 }));
      closeBtn.addEventListener('click', () => callbacks.onClose());
      header.append(titleH2, closeBtn);
      card.appendChild(header);

      const form = document.createElement('form');

      // Preview Card
      const previewRow = document.createElement('div');
      previewRow.style.cssText =
        'display:flex;align-items:center;gap:14px;padding:10px;margin-bottom:14px;border-radius:12px;background:var(--control-bg);border:0.5px solid var(--border-hairline)';

      const previewBox = document.createElement('div');
      previewBox.style.cssText =
        'width:56px;height:56px;border-radius:14px;overflow:hidden;flex-shrink:0;background:var(--tile-frame-bg);border:0.5px solid var(--border-hairline);box-shadow:var(--tile-shadow)';

      const previewMeta = document.createElement('div');
      previewMeta.style.cssText = 'flex:1;min-width:0';
      const previewTitleEl = document.createElement('div');
      previewTitleEl.style.cssText =
        'font-size:14.5px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      const previewDimsEl = document.createElement('div');
      previewDimsEl.style.cssText =
        'font-size:11px;color:var(--text-muted);margin-top:2px;font-variant-numeric:tabular-nums;display:none';
      previewMeta.append(previewTitleEl, previewDimsEl);

      const cycleBtn = document.createElement('button');
      cycleBtn.type = 'button';
      cycleBtn.className = 'icon-action-btn';
      cycleBtn.title = '切换图标';
      cycleBtn.setAttribute('aria-label', '切换图标');
      const refreshIconEl = createIcon('refresh-cw', { size: 14 });
      cycleBtn.appendChild(refreshIconEl);

      previewRow.append(previewBox, previewMeta, cycleBtn);
      form.appendChild(previewRow);

      // URL input
      const urlGroup = document.createElement('div');
      urlGroup.className = 'field-group';
      const urlLabel = document.createElement('label');
      urlLabel.className = 'field-label';
      urlLabel.htmlFor = 'hub-site-url';
      const urlSpan = document.createElement('span');
      urlSpan.textContent = '网址';
      urlLabel.appendChild(urlSpan);
      const urlInputEl = document.createElement('input');
      urlInputEl.id = 'hub-site-url';
      urlInputEl.className = 'hub-input';
      urlInputEl.dataset.testid = 'site-url-input';
      urlInputEl.type = 'text';
      urlInputEl.placeholder = 'react.dev';
      urlInputEl.value = urlInputVal;
      urlGroup.append(urlLabel, urlInputEl);
      form.appendChild(urlGroup);

      // Title input
      const titleGroup = document.createElement('div');
      titleGroup.className = 'field-group';
      const titleLabel = document.createElement('label');
      titleLabel.className = 'field-label';
      titleLabel.htmlFor = 'hub-site-title';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = '名称';
      titleLabel.appendChild(titleSpan);
      const titleInputEl = document.createElement('input');
      titleInputEl.id = 'hub-site-title';
      titleInputEl.className = 'hub-input';
      titleInputEl.dataset.testid = 'site-title-input';
      titleInputEl.type = 'text';
      titleInputEl.value = titleInputVal;
      titleGroup.append(titleLabel, titleInputEl);
      form.appendChild(titleGroup);

      // Icon modes
      const modeGroup = document.createElement('div');
      modeGroup.className = 'field-group';
      const modeLabel = document.createElement('div');
      modeLabel.className = 'field-label';
      const modeSpan = document.createElement('span');
      modeSpan.textContent = '风格';
      modeLabel.appendChild(modeSpan);
      const modeSeg = document.createElement('div');
      modeSeg.className = 'segmented-group';
      const modeBtns = new Map<IconMode, HTMLButtonElement>();
      for (const m of ICON_MODES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'segmented-btn';
        btn.textContent = m.label;
        btn.addEventListener('click', () => {
          iconModeVal = m.value;
          syncUi();
        });
        modeBtns.set(m.value, btn);
        modeSeg.appendChild(btn);
      }
      modeGroup.append(modeLabel, modeSeg);
      form.appendChild(modeGroup);

      // Size picker (desktop only)
      const sizeBtns = new Map<TileSize, HTMLButtonElement>();
      if (allowSizePicker) {
        const sizeGroup = document.createElement('div');
        sizeGroup.className = 'field-group';
        const sizeLabel = document.createElement('div');
        sizeLabel.className = 'field-label';
        const sizeSpan = document.createElement('span');
        sizeSpan.textContent = '尺寸';
        sizeLabel.appendChild(sizeSpan);
        const sizeSeg = document.createElement('div');
        sizeSeg.className = 'segmented-group';
        for (const sz of TILE_SIZES) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'segmented-btn';
          btn.textContent = sz.label;
          btn.addEventListener('click', () => {
            sizeVal = sz.value;
            syncUi();
          });
          sizeBtns.set(sz.value, btn);
          sizeSeg.appendChild(btn);
        }
        sizeGroup.append(sizeLabel, sizeSeg);
        form.appendChild(sizeGroup);
      }

      // Custom icon input + upload + reset
      const customGroup = document.createElement('div');
      customGroup.className = 'field-group';
      const customLabel = document.createElement('label');
      customLabel.className = 'field-label';
      customLabel.htmlFor = 'hub-site-custom-icon';
      const customLeft = document.createElement('span');
      customLeft.textContent = '自定义图标';
      const customActions = document.createElement('div');
      customActions.style.cssText = 'display:inline-flex;align-items:center;gap:10px';

      const resetCustomBtn = document.createElement('button');
      resetCustomBtn.type = 'button';
      resetCustomBtn.style.cssText =
        'border:none;background:transparent;color:var(--accent);font-size:12px;padding:0;display:none';
      resetCustomBtn.textContent = '重置';
      resetCustomBtn.addEventListener('click', () => {
        customIconVal = '';
        customInputEl.value = '';
        syncUi();
      });

      const uploadCustomBtn = document.createElement('button');
      uploadCustomBtn.type = 'button';
      uploadCustomBtn.style.cssText =
        'border:none;background:transparent;color:var(--text-secondary);font-size:12px;padding:0;display:inline-flex;align-items:center;gap:4px';
      uploadCustomBtn.append(createIcon('upload', { size: 12 }));
      const uploadText = document.createElement('span');
      uploadText.textContent = '上传';
      uploadCustomBtn.appendChild(uploadText);

      const uploadInput = document.createElement('input');
      uploadInput.type = 'file';
      uploadInput.accept = 'image/png,image/svg+xml,image/webp,image/jpeg,image/x-icon';
      uploadInput.style.display = 'none';
      uploadCustomBtn.addEventListener('click', () => uploadInput.click());

      customActions.append(resetCustomBtn, uploadCustomBtn, uploadInput);
      customLabel.append(customLeft, customActions);

      const customInputEl = document.createElement('input');
      customInputEl.id = 'hub-site-custom-icon';
      customInputEl.className = 'hub-input';
      customInputEl.type = 'text';
      customInputEl.placeholder = '可选 URL';
      customInputEl.value = customIconVal;

      customGroup.append(customLabel, customInputEl);
      form.appendChild(customGroup);

      const errorEl = document.createElement('div');
      errorEl.style.cssText = 'color:var(--danger);font-size:12px;margin-bottom:10px;display:none';
      form.appendChild(errorEl);

      // Submit buttons
      const actionsRow = document.createElement('div');
      actionsRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pill-btn';
      cancelBtn.textContent = '取消';
      cancelBtn.addEventListener('click', () => callbacks.onClose());
      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'pill-btn is-primary';
      saveBtn.dataset.testid = 'site-save-btn';
      saveBtn.textContent = initialSite ? '保存' : '添加';
      actionsRow.append(cancelBtn, saveBtn);
      form.appendChild(actionsRow);

      card.appendChild(form);
      backdrop.appendChild(card);

      favHandle = createFaviconEl({
        url: 'https://example.com',
        title: 'Site',
        customIconUrl: customIconVal.trim() || undefined,
        iconMode: iconModeVal,
        fontSize: 22,
      });
      previewBox.appendChild(favHandle.el);

      const syncUi = () => {
        const norm = normalizeUrl(urlInputVal);
        const previewUrl = norm?.url ?? 'https://example.com';
        const previewTitle = titleInputVal.trim() || suggestTitleFromUrl(previewUrl) || 'Site';

        previewTitleEl.textContent = previewTitle;
        const activeCand = !customIconVal.trim() ? candidates[candidateIdx] : undefined;
        if (activeCand?.width && activeCand?.height) {
          previewDimsEl.textContent = `${activeCand.width}×${activeCand.height}`;
          previewDimsEl.style.display = '';
        } else {
          previewDimsEl.style.display = 'none';
        }

        favHandle?.update({
          url: previewUrl,
          title: previewTitle,
          customIconUrl: customIconVal.trim() || undefined,
          iconMode: iconModeVal,
          fontSize: 22,
        });

        cycleBtn.disabled = resolvingIcon || !norm;
        if (resolvingIcon) {
          refreshIconEl.setAttribute('class', 'spin-icon');
        } else {
          refreshIconEl.removeAttribute('class');
        }

        for (const [m, btn] of modeBtns) {
          btn.classList.toggle('is-active', iconModeVal === m);
        }
        for (const [sz, btn] of sizeBtns) {
          btn.classList.toggle('is-active', sizeVal === sz);
        }

        resetCustomBtn.style.display = customIconVal ? '' : 'none';
        if (errorMsg) {
          errorEl.textContent = errorMsg;
          errorEl.style.display = '';
        } else {
          errorEl.style.display = 'none';
        }
      };

      const scheduleUrlResolve = () => {
        if (resolveDebounceTimer !== null) {
          window.clearTimeout(resolveDebounceTimer);
          resolveDebounceTimer = null;
        }
        const gen = ++resolveGeneration;
        const normalized = normalizeUrl(urlInputVal);
        if (!normalized) {
          candidates = [];
          resolvingIcon = false;
          syncUi();
          return;
        }
        if (!titleManuallyEdited) {
          const suggested = suggestTitleFromUrl(normalized.url);
          if (suggested) {
            titleInputVal = suggested;
            titleInputEl.value = suggested;
          }
        }
        resolvingIcon = true;
        syncUi();
        resolveDebounceTimer = window.setTimeout(() => {
          resolveDebounceTimer = null;
          void resolveFavicon(normalized.url).then((res) => {
            if (gen !== resolveGeneration || !backdropEl) return;
            resolvingIcon = false;
            candidates = res.candidates;
            candidateIdx = 0;
            syncUi();
          });
        }, 240);
      };

      urlInputEl.addEventListener('input', () => {
        urlInputVal = urlInputEl.value;
        errorMsg = '';
        scheduleUrlResolve();
      });

      titleInputEl.addEventListener('input', () => {
        titleInputVal = titleInputEl.value;
        titleManuallyEdited = true;
        syncUi();
      });

      customInputEl.addEventListener('input', () => {
        customIconVal = customInputEl.value;
        syncUi();
      });

      cycleBtn.addEventListener('click', () => {
        const normalized = normalizeUrl(urlInputVal);
        if (!normalized) return;
        if (candidates.length > 1) {
          candidateIdx = (candidateIdx + 1) % candidates.length;
          customIconVal = candidates[candidateIdx].src;
          customInputEl.value = customIconVal;
          syncUi();
          return;
        }
        const gen = ++resolveGeneration;
        resolvingIcon = true;
        syncUi();
        void resolveFavicon(normalized.url, { forceRefresh: true }).then((refreshed) => {
          if (gen !== resolveGeneration || !backdropEl) return;
          resolvingIcon = false;
          candidates = refreshed.candidates;
          candidateIdx = 0;
          if (refreshed.candidates.length > 0) {
            customIconVal = refreshed.candidates[0].src;
            customInputEl.value = customIconVal;
          }
          syncUi();
        });
      });

      uploadInput.addEventListener('change', () => {
        const file = uploadInput.files?.[0];
        uploadInput.value = '';
        if (!file) return;
        if (file.type === 'image/svg+xml') {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result !== 'string') return;
            if (reader.result.length > 280000) {
              errorMsg = 'SVG 文件过大，请选择更小或 PNG 格式图标';
              syncUi();
              return;
            }
            customIconVal = reader.result;
            customInputEl.value = customIconVal;
            errorMsg = '';
            syncUi();
          };
          reader.readAsDataURL(file);
          return;
        }

        const objectUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          try {
            const maxSide = 256;
            const scale = Math.min(1, maxSide / Math.max(1, img.naturalWidth, img.naturalHeight));
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0, w, h);
              customIconVal = canvas.toDataURL('image/png');
              customInputEl.value = customIconVal;
              errorMsg = '';
              syncUi();
            }
          } catch {
            errorMsg = '图标读取失败，请更换图片';
            syncUi();
          } finally {
            URL.revokeObjectURL(objectUrl);
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          errorMsg = '无法识别该图标文件';
          syncUi();
        };
        img.src = objectUrl;
      });

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const normalized = normalizeUrl(urlInputVal);
        if (!normalized) {
          errorMsg = '请输入有效网址';
          syncUi();
          return;
        }
        const finalTitle =
          titleInputVal.trim() || suggestTitleFromUrl(normalized.url) || normalized.hostname;
        callbacks.onSave({
          title: finalTitle,
          url: normalized.url,
          size: sizeVal,
          iconMode: iconModeVal,
          customIconUrl: customIconVal.trim() || undefined,
        });
      });

      backdropEl = backdrop;
      mountEl.appendChild(backdrop);
      scheduleUrlResolve();
      urlInputEl.focus();
    },
  };
}

// ---------------------------------------------------------------------------
// ContextMenu
// ---------------------------------------------------------------------------

export type ContextMenuTarget =
  | { kind: 'desktop' }
  | { kind: 'site'; site: SiteItem }
  | { kind: 'folder'; folder: FolderItem }
  | { kind: 'folder-item'; site: SiteItem; folderId: string };

export interface ContextMenuState {
  x: number;
  y: number;
  target: ContextMenuTarget;
}

export interface ContextMenuCallbacks {
  onClose(): void;
  onOpenSite(site: SiteItem, forceNewTab: boolean): void;
  onEditSite(site: SiteItem, scope: 'desktop' | 'folder', folderId?: string): void;
  onResizeItem(itemId: string, size: TileSize | FolderSize): void;
  onRefreshFavicon(site: SiteItem): void;
  onOpenFolder(folder: FolderItem): void;
  onDissolveFolder(folder: FolderItem): void;
  onExtractFromFolder(folderId: string, site: SiteItem): void;
  onDeleteTarget(target: ContextMenuTarget): void;
  onAddSite(): void;
  onCreateFolder(): void;
  onToggleEditMode(): void;
  onOpenAppearance(): void;
}

export interface ContextMenuController {
  mountEl: HTMLDivElement;
  show(menu: ContextMenuState): void;
  hide(): void;
  isOpen(): boolean;
  destroy(): void;
}

const SITE_SIZES: TileSize[] = ['1x1', '2x1', '1x2', '2x2'];
const FOLDER_SIZES: FolderSize[] = ['1x1', '2x2'];

export function createContextMenu(callbacks: ContextMenuCallbacks): ContextMenuController {
  const mountEl = document.createElement('div');
  let menuEl: HTMLDivElement | null = null;

  const makeMenuBtn = (
    iconName: Parameters<typeof createIcon>[0],
    label: string,
    onClick: () => void,
    danger = false,
  ): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = danger ? 'context-menu-btn is-danger' : 'context-menu-btn';
    btn.appendChild(createIcon(iconName, { size: 14 }));
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    btn.addEventListener('click', () => {
      onClick();
      callbacks.onClose();
    });
    return btn;
  };

  const makeDivider = () => {
    const d = document.createElement('div');
    d.className = 'menu-divider';
    return d;
  };

  const makeSectionTitle = (text: string) => {
    const d = document.createElement('div');
    d.style.cssText = 'font-size:11px;color:var(--text-muted);padding:2px 8px';
    d.textContent = text;
    return d;
  };

  const hide = () => {
    if (menuEl && menuEl.parentNode === mountEl) {
      mountEl.removeChild(menuEl);
    }
    menuEl = null;
  };

  const onWindowPointerDown = (ev: PointerEvent) => {
    if (menuEl && !menuEl.contains(ev.target as Node)) {
      callbacks.onClose();
    }
  };
  window.addEventListener('pointerdown', onWindowPointerDown);

  return {
    mountEl,
    isOpen: () => Boolean(menuEl),
    hide,
    show(menu: ContextMenuState) {
      hide();
      const root = document.createElement('div');
      root.className = 'context-menu';
      root.dataset.testid = 'context-menu';
      root.style.left = `${clamp(menu.x, 12, window.innerWidth - 236)}px`;
      root.style.top = `${clamp(menu.y, 12, window.innerHeight - 310)}px`;
      root.addEventListener('contextmenu', (e) => e.preventDefault());

      const { target } = menu;
      if (target.kind === 'site') {
        const { site } = target;
        root.append(
          makeMenuBtn('external-link', '打开网站', () => callbacks.onOpenSite(site, false)),
          makeMenuBtn('arrow-up-right', '在新标签页打开', () => callbacks.onOpenSite(site, true)),
          makeDivider(),
          makeSectionTitle('调整尺寸'),
        );
        const strip = document.createElement('div');
        strip.className = 'context-size-strip';
        for (const sz of SITE_SIZES) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = site.size === sz ? 'context-size-chip is-active' : 'context-size-chip';
          chip.textContent = sz;
          chip.addEventListener('click', () => {
            callbacks.onResizeItem(site.id, sz);
            callbacks.onClose();
          });
          strip.appendChild(chip);
        }
        root.append(
          strip,
          makeMenuBtn('pencil', '编辑名称与图标', () => callbacks.onEditSite(site, 'desktop')),
          makeMenuBtn('refresh-cw', '重新抓取图标', () => callbacks.onRefreshFavicon(site)),
          makeDivider(),
          makeMenuBtn('trash-2', '删除网站', () => callbacks.onDeleteTarget(target), true),
        );
      } else if (target.kind === 'folder') {
        const { folder } = target;
        root.append(
          makeMenuBtn('folder-open', '打开文件夹', () => callbacks.onOpenFolder(folder)),
          makeDivider(),
          makeSectionTitle('文件夹尺寸'),
        );
        const strip = document.createElement('div');
        strip.className = 'context-size-strip';
        for (const sz of FOLDER_SIZES) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = folder.size === sz ? 'context-size-chip is-active' : 'context-size-chip';
          chip.textContent = sz === '1x1' ? '1×1 紧凑' : '2×2 大文件夹';
          chip.addEventListener('click', () => {
            callbacks.onResizeItem(folder.id, sz);
            callbacks.onClose();
          });
          strip.appendChild(chip);
        }
        root.append(
          strip,
          makeMenuBtn('folder-sync', '解散文件夹（释放图标）', () => callbacks.onDissolveFolder(folder)),
          makeDivider(),
          makeMenuBtn('trash-2', '删除文件夹', () => callbacks.onDeleteTarget(target), true),
        );
      } else if (target.kind === 'folder-item') {
        const { site, folderId } = target;
        root.append(
          makeMenuBtn('external-link', '打开网站', () => callbacks.onOpenSite(site, false)),
          makeMenuBtn('pencil', '编辑网站', () => callbacks.onEditSite(site, 'folder', folderId)),
          makeMenuBtn('arrow-down-to-line', '移出到桌面', () => callbacks.onExtractFromFolder(folderId, site)),
          makeDivider(),
          makeMenuBtn('trash-2', '删除网站', () => callbacks.onDeleteTarget(target), true),
        );
      } else {
        root.append(
          makeMenuBtn('plus', '添加网站', () => callbacks.onAddSite()),
          makeMenuBtn('folder-plus', '新建文件夹', () => callbacks.onCreateFolder()),
          makeDivider(),
          makeMenuBtn('sparkles', '整理桌面图标', () => callbacks.onToggleEditMode()),
          makeMenuBtn('sliders-horizontal', '外观与大小设置', () => callbacks.onOpenAppearance()),
        );
      }

      menuEl = root;
      mountEl.appendChild(root);
    },
    destroy() {
      hide();
      window.removeEventListener('pointerdown', onWindowPointerDown);
    },
  };
}
