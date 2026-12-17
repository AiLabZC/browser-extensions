import { SEARCH_ENGINES } from '../data/defaults.ts';
import type { DesktopItem, FolderItem, HubSettings, PageData, SearchEngineId, SiteItem } from '../types/hub.ts';
import { createIcon } from '../utils/icons.ts';
import { createFaviconEl, type FaviconHandle } from './faviconEl.ts';

const ENGINE_ORDER: SearchEngineId[] = ['google', 'bing', 'baidu', 'duckduckgo'];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function formatClock(date: Date): { time: string; dateLabel: string } {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return {
    time: `${hh}:${mm}`,
    dateLabel: `${month}/${day} 周${WEEKDAYS[date.getDay()]}`,
  };
}

interface IndexedEntry {
  kind: 'site' | 'folder';
  id: string;
  titleLower: string;
  urlLower: string;
  site?: SiteItem;
  folder?: FolderItem;
}

export interface TopBarCallbacks {
  onOpenAddModal(): void;
  onToggleAppearance(): void;
  onToggleEditMode(): void;
  onChangeIconSize(size: number): void;
  onCreateEmptyFolder(): void;
  onCycleSearchEngine(next: SearchEngineId): void;
  onSelectSite(site: SiteItem, metaKey: boolean): void;
  onSelectFolder(folder: FolderItem): void;
}

export interface TopBarController {
  headerEl: HTMLElement;
  toolbarWrapEl: HTMLDivElement;
  searchInputEl: HTMLInputElement;
  focusSearch(): void;
  update(opts: {
    pages: PageData[];
    settings: HubSettings;
    editMode: boolean;
    appearanceOpen: boolean;
  }): void;
  destroy(): void;
}

export function collectAllSitesAndFolders(pages: Array<{ items: DesktopItem[] }>): {
  sites: Array<{ site: SiteItem; folderTitle?: string }>;
  folders: FolderItem[];
} {
  const sites: Array<{ site: SiteItem; folderTitle?: string }> = [];
  const folders: FolderItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (item.type === 'site') {
        sites.push({ site: item });
      } else {
        folders.push(item);
        for (const child of item.items) {
          sites.push({ site: child, folderTitle: item.title });
        }
      }
    }
  }
  return { sites, folders };
}

export function createTopBar(callbacks: TopBarCallbacks): TopBarController {
  const headerEl = document.createElement('header');
  headerEl.className = 'top-bar';

  // Left: Clock
  const leftEl = document.createElement('div');
  leftEl.className = 'top-bar-left';
  const clockBlock = document.createElement('div');
  clockBlock.className = 'clock-block';
  const clockTimeEl = document.createElement('span');
  clockTimeEl.className = 'clock-time';
  const clockDateEl = document.createElement('span');
  clockDateEl.className = 'clock-date';
  clockBlock.append(clockTimeEl, clockDateEl);

  // Center: Search
  const centerEl = document.createElement('div');
  centerEl.className = 'top-bar-center';
  const searchPillEl = document.createElement('div');
  searchPillEl.className = 'search-pill';
  const engineSwitchBtn = document.createElement('button');
  engineSwitchBtn.type = 'button';
  engineSwitchBtn.className = 'engine-switch-btn';
  engineSwitchBtn.appendChild(createIcon('search', { size: 14 }));

  const searchInputEl = document.createElement('input');
  searchInputEl.className = 'search-input';
  searchInputEl.type = 'text';
  searchPillEl.append(engineSwitchBtn, searchInputEl);

  const dropdownEl = document.createElement('div');
  dropdownEl.className = 'search-dropdown';

  // Right: Action buttons
  const rightEl = document.createElement('div');
  rightEl.className = 'top-bar-right';
  const actionBarEl = document.createElement('div');
  actionBarEl.className = 'quiet-action-bar';

  const addSiteBtn = document.createElement('button');
  addSiteBtn.type = 'button';
  addSiteBtn.className = 'icon-action-btn';
  addSiteBtn.title = '添加网站';
  addSiteBtn.setAttribute('aria-label', '添加网站');
  addSiteBtn.dataset.testid = 'add-site-btn';
  addSiteBtn.appendChild(createIcon('plus', { size: 16, strokeWidth: 1.8 }));

  const appearanceBtn = document.createElement('button');
  appearanceBtn.type = 'button';
  appearanceBtn.className = 'icon-action-btn';
  appearanceBtn.title = '外观与大小';
  appearanceBtn.setAttribute('aria-label', '外观与大小');
  appearanceBtn.dataset.testid = 'appearance-btn';
  appearanceBtn.appendChild(createIcon('sliders-horizontal', { size: 15, strokeWidth: 1.8 }));

  const editModeBtn = document.createElement('button');
  editModeBtn.type = 'button';
  editModeBtn.className = 'icon-action-btn';
  editModeBtn.title = '整理';
  editModeBtn.setAttribute('aria-label', '整理');
  editModeBtn.dataset.testid = 'edit-mode-btn';
  const checkActionIcon = createIcon('check', { size: 15, strokeWidth: 2.1 });
  const gridActionIcon = createIcon('layout-grid', { size: 15, strokeWidth: 1.8 });
  editModeBtn.appendChild(gridActionIcon);

  actionBarEl.append(addSiteBtn, appearanceBtn, editModeBtn);
  rightEl.appendChild(actionBarEl);
  headerEl.append(leftEl, centerEl, rightEl);

  // Edit toolbar
  const toolbarWrapEl = document.createElement('div');
  toolbarWrapEl.className = 'edit-toolbar-wrap';
  toolbarWrapEl.style.display = 'none';
  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'edit-toolbar';
  toolbarEl.dataset.testid = 'edit-toolbar';

  const sliderLabelEl = document.createElement('label');
  sliderLabelEl.className = 'edit-slider-group';
  const editRangeEl = document.createElement('input');
  editRangeEl.type = 'range';
  editRangeEl.className = 'hub-range';
  editRangeEl.min = '52';
  editRangeEl.max = '108';
  editRangeEl.step = '1';
  editRangeEl.dataset.testid = 'edit-icon-size-slider';
  editRangeEl.setAttribute('aria-label', '图标大小');
  editRangeEl.style.width = '120px';
  const editRangeValueEl = document.createElement('span');
  editRangeValueEl.className = 'edit-slider-value';
  sliderLabelEl.append(editRangeEl, editRangeValueEl);

  const newFolderBtn = document.createElement('button');
  newFolderBtn.type = 'button';
  newFolderBtn.className = 'icon-action-btn';
  newFolderBtn.title = '新建文件夹';
  newFolderBtn.setAttribute('aria-label', '新建文件夹');
  newFolderBtn.appendChild(createIcon('folder-plus', { size: 15 }));

  const doneEditBtn = document.createElement('button');
  doneEditBtn.type = 'button';
  doneEditBtn.className = 'icon-action-btn is-primary';
  doneEditBtn.title = '完成';
  doneEditBtn.setAttribute('aria-label', '完成');
  doneEditBtn.appendChild(createIcon('check', { size: 15 }));

  toolbarEl.append(sliderLabelEl, newFolderBtn, doneEditBtn);
  toolbarWrapEl.appendChild(toolbarEl);

  let currentSettings: HubSettings | null = null;
  let lastPagesRef: PageData[] | null = null;
  let indexedEntries: IndexedEntry[] = [];
  let searchQuery = '';
  let searchFocused = false;
  let activeIndex = 0;
  let blurTimer: number | null = null;
  let clockTimer: number | null = null;
  let dropdownFavicons: FaviconHandle[] = [];
  let matches: IndexedEntry[] = [];
  let destroyed = false;

  const syncClockText = () => {
    const { time, dateLabel } = formatClock(new Date());
    if (clockTimeEl.textContent !== time) clockTimeEl.textContent = time;
    if (clockDateEl.textContent !== dateLabel) clockDateEl.textContent = dateLabel;
  };

  const stopClockTimer = () => {
    if (clockTimer !== null) {
      window.clearTimeout(clockTimer);
      clockTimer = null;
    }
  };

  const scheduleNextClockTick = () => {
    stopClockTimer();
    if (destroyed || !currentSettings?.showClock || document.hidden) return;
    syncClockText();
    const delayMs = 60_000 - (Date.now() % 60_000) + 25;
    clockTimer = window.setTimeout(() => {
      clockTimer = null;
      scheduleNextClockTick();
    }, delayMs);
  };

  const onVisibilityChange = () => {
    if (!currentSettings?.showClock) return;
    if (document.hidden) {
      stopClockTimer();
    } else {
      scheduleNextClockTick();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  const rebuildIndex = (pages: PageData[]) => {
    const entries: IndexedEntry[] = [];
    const { sites, folders } = collectAllSitesAndFolders(pages);
    for (const { site } of sites) {
      entries.push({
        kind: 'site',
        id: site.id,
        titleLower: site.title.toLowerCase(),
        urlLower: site.url.toLowerCase(),
        site,
      });
    }
    for (const folder of folders) {
      entries.push({
        kind: 'folder',
        id: folder.id,
        titleLower: folder.title.toLowerCase(),
        urlLower: '',
        folder,
      });
    }
    indexedEntries = entries;
  };

  const clearDropdownFavicons = () => {
    for (const fh of dropdownFavicons) fh.destroy();
    dropdownFavicons = [];
  };

  const renderDropdown = () => {
    clearDropdownFavicons();
    dropdownEl.textContent = '';

    const trimmed = searchQuery.trim();
    const shouldShow = searchFocused && trimmed.length > 0 && Boolean(currentSettings?.showSearch);
    if (!shouldShow) {
      if (dropdownEl.parentNode === centerEl) centerEl.removeChild(dropdownEl);
      matches = [];
      return;
    }

    const q = trimmed.toLowerCase();
    const matched: IndexedEntry[] = [];
    for (let i = 0; i < indexedEntries.length && matched.length < 6; i += 1) {
      const entry = indexedEntries[i];
      if (entry.titleLower.includes(q) || (entry.urlLower && entry.urlLower.includes(q))) {
        matched.push(entry);
      }
    }
    matches = matched;
    if (activeIndex >= matched.length) activeIndex = 0;

    for (let idx = 0; idx < matched.length; idx += 1) {
      const match = matched[idx];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = idx === activeIndex ? 'search-result-row is-active' : 'search-result-row';

      const iconWrap = document.createElement('div');
      iconWrap.style.cssText = 'width:28px;height:28px;border-radius:7px;overflow:hidden;flex-shrink:0';
      if (match.kind === 'site' && match.site) {
        const fh = createFaviconEl({
          url: match.site.url,
          title: match.site.title,
          customIconUrl: match.site.customIconUrl,
          iconMode: match.site.iconMode,
          fontSize: 13,
          compact: true,
        });
        dropdownFavicons.push(fh);
        iconWrap.appendChild(fh.el);
      } else if (match.folder) {
        const badge = document.createElement('div');
        badge.style.cssText =
          'width:100%;height:100%;background:var(--control-active);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600';
        badge.textContent = String(match.folder.items.length);
        iconWrap.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'search-result-meta';
      const titleEl = document.createElement('div');
      titleEl.className = 'search-result-title';
      titleEl.textContent = match.kind === 'site' ? match.site!.title : match.folder!.title;
      meta.appendChild(titleEl);

      row.append(iconWrap, meta);
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (match.kind === 'site' && match.site) {
          callbacks.onSelectSite(match.site, e.metaKey || e.ctrlKey);
        } else if (match.folder) {
          searchQuery = '';
          searchInputEl.value = '';
          callbacks.onSelectFolder(match.folder);
          renderDropdown();
        }
      });
      dropdownEl.appendChild(row);
    }

    const fallbackRow = document.createElement('button');
    fallbackRow.type = 'button';
    fallbackRow.className = matched.length === 0 ? 'search-result-row is-active' : 'search-result-row';
    const fallbackIcon = document.createElement('div');
    fallbackIcon.style.cssText =
      'width:28px;height:28px;border-radius:7px;background:var(--control-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0';
    fallbackIcon.appendChild(createIcon('search', { size: 14 }));
    const fallbackMeta = document.createElement('div');
    fallbackMeta.className = 'search-result-meta';
    const fallbackTitle = document.createElement('div');
    fallbackTitle.className = 'search-result-title';
    fallbackTitle.textContent = trimmed;
    fallbackMeta.appendChild(fallbackTitle);
    fallbackRow.append(fallbackIcon, fallbackMeta);
    fallbackRow.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!currentSettings) return;
      const engine = SEARCH_ENGINES[currentSettings.searchEngine] ?? SEARCH_ENGINES.google;
      const targetUrl = engine.buildUrl(trimmed);
      if (currentSettings.openInNewTab || e.metaKey || e.ctrlKey) {
        window.open(targetUrl, '_blank', 'noopener');
      } else {
        window.location.href = targetUrl;
      }
    });
    dropdownEl.appendChild(fallbackRow);

    if (dropdownEl.parentNode !== centerEl) centerEl.appendChild(dropdownEl);
  };

  engineSwitchBtn.addEventListener('click', () => {
    if (!currentSettings) return;
    const idx = ENGINE_ORDER.indexOf(currentSettings.searchEngine);
    const next = ENGINE_ORDER[(idx + 1) % ENGINE_ORDER.length];
    callbacks.onCycleSearchEngine(next);
  });

  searchInputEl.addEventListener('input', () => {
    searchQuery = searchInputEl.value;
    activeIndex = 0;
    renderDropdown();
  });

  searchInputEl.addEventListener('focus', () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    searchFocused = true;
    renderDropdown();
  });

  searchInputEl.addEventListener('blur', () => {
    blurTimer = window.setTimeout(() => {
      blurTimer = null;
      searchFocused = false;
      renderDropdown();
    }, 140);
  });

  searchInputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' && matches.length > 0) {
      ev.preventDefault();
      activeIndex = (activeIndex + 1) % matches.length;
      const rows = dropdownEl.querySelectorAll('.search-result-row');
      rows.forEach((r, idx) => r.classList.toggle('is-active', idx === activeIndex));
      return;
    }
    if (ev.key === 'ArrowUp' && matches.length > 0) {
      ev.preventDefault();
      activeIndex = (activeIndex - 1 + matches.length) % matches.length;
      const rows = dropdownEl.querySelectorAll('.search-result-row');
      rows.forEach((r, idx) => r.classList.toggle('is-active', idx === activeIndex));
      return;
    }
    if (ev.key === 'Escape') {
      searchQuery = '';
      searchInputEl.value = '';
      renderDropdown();
      searchInputEl.blur();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const q = searchQuery.trim();
      if (!q) return;
      if (matches.length > 0 && !ev.shiftKey) {
        const chosen = matches[activeIndex] ?? matches[0];
        if (chosen.kind === 'site' && chosen.site) {
          callbacks.onSelectSite(chosen.site, ev.metaKey || ev.ctrlKey);
          return;
        }
        if (chosen.kind === 'folder' && chosen.folder) {
          searchQuery = '';
          searchInputEl.value = '';
          renderDropdown();
          callbacks.onSelectFolder(chosen.folder);
          return;
        }
      }
      if (!currentSettings) return;
      const engine = SEARCH_ENGINES[currentSettings.searchEngine] ?? SEARCH_ENGINES.google;
      const targetUrl = engine.buildUrl(q);
      if (currentSettings.openInNewTab || ev.metaKey || ev.ctrlKey) {
        window.open(targetUrl, '_blank', 'noopener');
      } else {
        window.location.href = targetUrl;
      }
    }
  });

  addSiteBtn.addEventListener('click', () => callbacks.onOpenAddModal());
  appearanceBtn.addEventListener('click', () => callbacks.onToggleAppearance());
  editModeBtn.addEventListener('click', () => callbacks.onToggleEditMode());
  newFolderBtn.addEventListener('click', () => callbacks.onCreateEmptyFolder());
  doneEditBtn.addEventListener('click', () => callbacks.onToggleEditMode());
  editRangeEl.addEventListener('input', () => {
    const val = Number(editRangeEl.value);
    editRangeValueEl.textContent = `${val}px`;
    callbacks.onChangeIconSize(val);
  });

  return {
    headerEl,
    toolbarWrapEl,
    searchInputEl,
    focusSearch() {
      if (currentSettings?.showSearch) {
        searchInputEl.focus();
      }
    },
    update({ pages, settings, editMode, appearanceOpen }) {
      const prevShowClock = currentSettings?.showClock;
      currentSettings = settings;

      if (pages !== lastPagesRef) {
        lastPagesRef = pages;
        rebuildIndex(pages);
      }

      // Clock visibility & minute-aligned schedule
      if (settings.showClock) {
        if (clockBlock.parentNode !== leftEl) leftEl.appendChild(clockBlock);
        if (!prevShowClock || clockTimer === null) {
          scheduleNextClockTick();
        }
      } else {
        stopClockTimer();
        if (clockBlock.parentNode === leftEl) leftEl.removeChild(clockBlock);
      }

      // Search pill
      const engine = SEARCH_ENGINES[settings.searchEngine] ?? SEARCH_ENGINES.google;
      if (settings.showSearch) {
        if (searchPillEl.parentNode !== centerEl) centerEl.insertBefore(searchPillEl, dropdownEl.parentNode === centerEl ? dropdownEl : null);
        engineSwitchBtn.title = engine.name;
        engineSwitchBtn.setAttribute('aria-label', `切换搜索引擎 (${engine.name})`);
        if (searchInputEl.placeholder !== engine.placeholder) {
          searchInputEl.placeholder = engine.placeholder;
        }
      } else if (searchPillEl.parentNode === centerEl) {
        centerEl.removeChild(searchPillEl);
      }
      if (searchFocused && searchQuery.trim()) {
        renderDropdown();
      }

      // Action bar state
      actionBarEl.classList.toggle('is-active', editMode || appearanceOpen);
      appearanceBtn.classList.toggle('is-primary', appearanceOpen);
      editModeBtn.classList.toggle('is-primary', editMode);
      const label = editMode ? '完成' : '整理';
      editModeBtn.title = label;
      editModeBtn.setAttribute('aria-label', label);
      const targetIcon = editMode ? checkActionIcon : gridActionIcon;
      if (editModeBtn.firstChild !== targetIcon) {
        editModeBtn.replaceChildren(targetIcon);
      }

      // Edit toolbar
      toolbarWrapEl.style.display = editMode ? '' : 'none';
      if (editMode) {
        const sizeStr = String(settings.iconSize);
        if (editRangeEl.value !== sizeStr) editRangeEl.value = sizeStr;
        const readout = `${settings.iconSize}px`;
        if (editRangeValueEl.textContent !== readout) editRangeValueEl.textContent = readout;
      }
    },
    destroy() {
      destroyed = true;
      stopClockTimer();
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      clearDropdownFavicons();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    },
  };
}
