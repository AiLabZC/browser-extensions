import { createDefaultState, DEFAULT_SETTINGS } from '../data/defaults.ts';
import type { DesktopItem, HubSettings, HubState, IconCacheEntry, PageData, SiteItem, WallpaperId } from '../types/hub';

export const STATE_KEY = 'ego_hub_state_v1';
export const WALLPAPER_KEY = 'ego_hub_wallpaper_v1';
export const ICON_CACHE_KEY = 'ego_hub_icon_cache_v9';
export const ICON_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const WARM_STATE_KEY = 'ego_hub_warm_state_v1';
const WARM_ICON_KEY = 'ego_hub_warm_icons_v1';
const MAX_WARM_WALLPAPER_CHARS = 200_000;

function normalizeCompareUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().toLowerCase();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${host}${path}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

const VALID_WALLPAPERS = new Set<WallpaperId>([
  'editorial-auto',
  'editorial-dark',
  'editorial-light',
  'editorial-warm',
  'custom',
]);

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

function getLocalStorageSafe(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

async function readStorageValues(keys: string[]): Promise<Record<string, unknown>> {
  if (hasChromeStorage()) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (result) => {
          if (chrome.runtime?.lastError) {
            resolve({});
            return;
          }
          resolve((result as Record<string, unknown>) ?? {});
        });
      } catch {
        resolve({});
      }
    });
  }
  const ls = getLocalStorageSafe();
  const out: Record<string, unknown> = {};
  if (!ls) return out;
  for (const key of keys) {
    try {
      const raw = ls.getItem(key);
      if (raw !== null) {
        out[key] = JSON.parse(raw);
      }
    } catch {
      // Ignore malformed preview entry.
    }
  }
  return out;
}

async function writeStorageRecord(record: Record<string, unknown>): Promise<void> {
  if (hasChromeStorage()) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(record, () => resolve());
      } catch {
        resolve();
      }
    });
  }
  const ls = getLocalStorageSafe();
  if (!ls) return;
  for (const [key, value] of Object.entries(record)) {
    try {
      ls.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota errors in preview mode.
    }
  }
}

async function removeStorageKey(key: string): Promise<void> {
  if (hasChromeStorage()) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.remove(key, () => resolve());
      } catch {
        resolve();
      }
    });
  }
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    ls.removeItem(key);
  } catch {
    // Ignore errors in preview mode.
  }
}

function sanitizeSite(raw: unknown): SiteItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.url !== 'string' || !obj.url.trim()) return null;
  const validSizes = new Set(['1x1', '2x1', '1x2', '2x2']);
  const validModes = new Set(['auto', 'full', 'light-plate', 'dark-plate', 'monogram']);
  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : `site_${Math.random().toString(36).slice(2, 8)}`,
    type: 'site',
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title : obj.url,
    url: obj.url,
    size: typeof obj.size === 'string' && validSizes.has(obj.size) ? (obj.size as SiteItem['size']) : '1x1',
    customIconUrl: typeof obj.customIconUrl === 'string' && obj.customIconUrl ? obj.customIconUrl : undefined,
    iconMode: typeof obj.iconMode === 'string' && validModes.has(obj.iconMode) ? (obj.iconMode as SiteItem['iconMode']) : 'auto',
  };
}

function sanitizeItem(raw: unknown): DesktopItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === 'folder') {
    const items = Array.isArray(obj.items)
      ? obj.items.map(sanitizeSite).filter((s): s is SiteItem => Boolean(s))
      : [];
    return {
      id: typeof obj.id === 'string' && obj.id ? obj.id : `folder_${Math.random().toString(36).slice(2, 8)}`,
      type: 'folder',
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title : '文件夹',
      size: obj.size === '2x2' ? '2x2' : '1x1',
      items,
    };
  }
  return sanitizeSite(raw);
}

export function sanitizeHubState(raw: unknown): HubState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.pages)) return null;

  const pages: PageData[] = obj.pages
    .map((p, idx) => {
      if (!p || typeof p !== 'object') return null;
      const pageObj = p as Record<string, unknown>;
      const items = Array.isArray(pageObj.items)
        ? pageObj.items.map(sanitizeItem).filter((i): i is DesktopItem => Boolean(i))
        : [];
      return {
        id: typeof pageObj.id === 'string' && pageObj.id ? pageObj.id : `page_${idx}`,
        items,
      };
    })
    .filter((p): p is PageData => Boolean(p));

  if (pages.length === 0) return null;

  const rawVersion = Number(obj.version ?? 1);
  const isLegacyV1 = rawVersion < 2;
  const isLegacyPreV3 = rawVersion < 3;

  if (isLegacyPreV3 && Array.isArray(obj.dock) && obj.dock.length > 0) {
    const existingIds = new Set<string>();
    const existingUrls = new Set<string>();
    for (const page of pages) {
      for (const item of page.items) {
        existingIds.add(item.id);
        if (item.type === 'site') {
          existingUrls.add(normalizeCompareUrl(item.url));
        } else {
          for (const child of item.items) {
            existingIds.add(child.id);
            existingUrls.add(normalizeCompareUrl(child.url));
          }
        }
      }
    }

    const migrated: SiteItem[] = [];
    for (const rawDock of obj.dock) {
      const site = sanitizeSite(rawDock);
      if (!site) continue;
      const normalizedUrl = normalizeCompareUrl(site.url);
      if (existingIds.has(site.id) || existingUrls.has(normalizedUrl)) continue;
      existingIds.add(site.id);
      existingUrls.add(normalizedUrl);
      migrated.push({ ...site, size: '1x1' });
    }

    if (migrated.length > 0) {
      const firstItems = pages[0].items;
      const lastItem = firstItems[firstItems.length - 1];
      if (lastItem && lastItem.type === 'folder') {
        firstItems.splice(firstItems.length - 1, 0, ...migrated);
      } else {
        firstItems.push(...migrated);
      }
    }
  }

  const rawSettings = (obj.settings && typeof obj.settings === 'object' ? obj.settings : {}) as Record<string, unknown>;
  const rawWp = typeof rawSettings.wallpaper === 'string' ? (rawSettings.wallpaper as WallpaperId) : DEFAULT_SETTINGS.wallpaper;
  const wallpaper: WallpaperId = VALID_WALLPAPERS.has(rawWp) ? rawWp : 'editorial-auto';

  const settings: HubSettings = {
    ...DEFAULT_SETTINGS,
    ...(rawSettings as Partial<HubSettings>),
    wallpaper,
    customWallpaperUrl:
      typeof rawSettings.customWallpaperUrl === 'string' && rawSettings.customWallpaperUrl
        ? rawSettings.customWallpaperUrl
        : undefined,
    showClock: isLegacyV1 ? false : Boolean(rawSettings.showClock ?? DEFAULT_SETTINGS.showClock),
    showSearch: isLegacyV1 ? false : Boolean(rawSettings.showSearch ?? DEFAULT_SETTINGS.showSearch),
    iconSize: Math.min(108, Math.max(52, Number(rawSettings.iconSize ?? DEFAULT_SETTINGS.iconSize) || DEFAULT_SETTINGS.iconSize)),
    wallpaperBlur: Math.min(28, Math.max(0, Number(rawSettings.wallpaperBlur ?? 0) || 0)),
    wallpaperDim: Math.min(60, Math.max(0, Number(rawSettings.wallpaperDim ?? 0) || 0)),
  };

  const currentPage = Math.min(
    pages.length - 1,
    Math.max(0, Number(obj.currentPage ?? 0) || 0),
  );

  return {
    version: 3,
    currentPage,
    pages,
    settings,
  };
}

function buildSlimStateForStorage(state: HubState): HubState {
  if (!state.settings.customWallpaperUrl || !state.settings.customWallpaperUrl.startsWith('data:')) {
    return state;
  }
  return {
    ...state,
    settings: {
      ...state.settings,
      customWallpaperUrl: undefined,
    },
  };
}

function writeWarmStateMirror(state: HubState): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    const wp = state.settings.customWallpaperUrl;
    const warmState =
      wp && wp.length > MAX_WARM_WALLPAPER_CHARS
        ? { ...state, settings: { ...state.settings, customWallpaperUrl: undefined } }
        : state;
    ls.setItem(WARM_STATE_KEY, JSON.stringify(warmState));
  } catch {
    // Ignore localStorage quota issues.
  }
}

export function loadWarmHubStateSync(): HubState | null {
  const ls = getLocalStorageSafe();
  if (!ls) return null;
  try {
    const raw = ls.getItem(WARM_STATE_KEY);
    if (!raw) return null;
    return sanitizeHubState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function cleanIconCacheData(data: unknown): Record<string, IconCacheEntry> {
  const now = Date.now();
  const cleaned: Record<string, IconCacheEntry> = {};
  if (data && typeof data === 'object') {
    for (const [host, entry] of Object.entries(data as Record<string, IconCacheEntry>)) {
      if (entry && typeof entry.src === 'string' && now - entry.updatedAt < ICON_CACHE_TTL_MS) {
        cleaned[host] = entry;
      }
    }
  }
  return cleaned;
}

let memoryIconCache: Record<string, IconCacheEntry> | null = null;
let warmIconCache: Record<string, IconCacheEntry> | null = null;
let iconCacheLoadPromise: Promise<Record<string, IconCacheEntry>> | null = null;

function writeWarmIconMirror(cache: Record<string, IconCacheEntry>): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    ls.setItem(WARM_ICON_KEY, JSON.stringify(cache));
  } catch {
    // Ignore quota errors.
  }
}

export function getWarmIconCacheSync(): Record<string, IconCacheEntry> {
  if (memoryIconCache) return memoryIconCache;
  if (warmIconCache) return warmIconCache;
  const ls = getLocalStorageSafe();
  if (!ls) {
    warmIconCache = {};
    return warmIconCache;
  }
  try {
    const raw = ls.getItem(WARM_ICON_KEY);
    warmIconCache = raw ? cleanIconCacheData(JSON.parse(raw)) : {};
  } catch {
    warmIconCache = {};
  }
  return warmIconCache;
}

let lastSavedStateJson = '';
let lastSavedWallpaper: string | undefined = undefined;

export interface AuthoritativeHubData {
  state: HubState;
  iconCache: Record<string, IconCacheEntry>;
  fromDefault: boolean;
}

export async function loadAuthoritativeHubData(): Promise<AuthoritativeHubData> {
  const result = await readStorageValues([STATE_KEY, WALLPAPER_KEY, ICON_CACHE_KEY]);
  const sanitized = sanitizeHubState(result[STATE_KEY]);
  const separateWp =
    typeof result[WALLPAPER_KEY] === 'string' && result[WALLPAPER_KEY]
      ? (result[WALLPAPER_KEY] as string)
      : undefined;

  let state: HubState;
  let fromDefault = false;

  if (sanitized) {
    state = sanitized;
    const inlineWp = sanitized.settings.customWallpaperUrl;
    if (!separateWp && inlineWp && inlineWp.startsWith('data:')) {
      // Transparently migrate inline base64 wallpaper into dedicated key without re-inflating STATE_KEY.
      const slim = buildSlimStateForStorage(sanitized);
      lastSavedStateJson = JSON.stringify(slim);
      lastSavedWallpaper = inlineWp;
      void writeStorageRecord({ [WALLPAPER_KEY]: inlineWp, [STATE_KEY]: slim });
    } else {
      if (separateWp) {
        state = {
          ...sanitized,
          settings: {
            ...sanitized.settings,
            customWallpaperUrl: separateWp,
          },
        };
      }
      lastSavedStateJson = JSON.stringify(buildSlimStateForStorage(state));
      lastSavedWallpaper = separateWp ?? state.settings.customWallpaperUrl;
    }
    writeWarmStateMirror(state);
  } else {
    state = createDefaultState();
    if (separateWp) {
      state.settings.customWallpaperUrl = separateWp;
    }
    fromDefault = true;
    lastSavedStateJson = '';
    lastSavedWallpaper = separateWp;
  }

  const cleanedIcons = cleanIconCacheData(result[ICON_CACHE_KEY]);
  memoryIconCache = cleanedIcons;
  warmIconCache = cleanedIcons;
  iconCacheLoadPromise = Promise.resolve(cleanedIcons);
  if (Object.keys(cleanedIcons).length > 0) {
    writeWarmIconMirror(cleanedIcons);
  }

  return {
    state,
    iconCache: cleanedIcons,
    fromDefault,
  };
}

export async function loadHubState(): Promise<HubState> {
  const { state } = await loadAuthoritativeHubData();
  return state;
}

let saveTimer: number | null = null;
let pendingState: HubState | null = null;

async function commitStateNow(state: HubState): Promise<void> {
  writeWarmStateMirror(state);
  const slim = buildSlimStateForStorage(state);
  const slimJson = JSON.stringify(slim);
  if (slimJson === lastSavedStateJson) {
    return;
  }
  lastSavedStateJson = slimJson;
  await writeStorageRecord({ [STATE_KEY]: slim });
}

export function scheduleSaveHubState(state: HubState): void {
  writeWarmStateMirror(state);
  pendingState = state;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    if (pendingState) {
      const next = pendingState;
      pendingState = null;
      void commitStateNow(next);
    }
  }, 140);
}

export async function saveHubStateNow(state: HubState): Promise<void> {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  pendingState = null;
  await commitStateNow(state);
}

export async function saveWallpaperUrl(dataUrl?: string): Promise<void> {
  const normalized = typeof dataUrl === 'string' && dataUrl ? dataUrl : undefined;
  lastSavedWallpaper = normalized;
  if (normalized) {
    await writeStorageRecord({ [WALLPAPER_KEY]: normalized });
  } else {
    await removeStorageKey(WALLPAPER_KEY);
  }
}

export function subscribeStorageChanges(onStateUpdated: (nextState: HubState) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }
  const handler = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== 'local') return;
    const stateChange = changes[STATE_KEY];
    const wpChange = changes[WALLPAPER_KEY];
    if (!stateChange && !wpChange) return;

    const nextStateJson = stateChange?.newValue ? JSON.stringify(stateChange.newValue) : '';
    const nextWp =
      wpChange !== undefined
        ? (typeof wpChange.newValue === 'string' && wpChange.newValue ? wpChange.newValue : undefined)
        : lastSavedWallpaper;

    const stateChangedExternally = Boolean(stateChange && nextStateJson !== lastSavedStateJson);
    const wpChangedExternally = Boolean(wpChange && nextWp !== lastSavedWallpaper);
    if (!stateChangedExternally && !wpChangedExternally) {
      return;
    }

    void readStorageValues([STATE_KEY, WALLPAPER_KEY]).then((result) => {
      const sanitized = sanitizeHubState(result[STATE_KEY]);
      if (!sanitized) return;
      const wp =
        typeof result[WALLPAPER_KEY] === 'string' && result[WALLPAPER_KEY]
          ? (result[WALLPAPER_KEY] as string)
          : undefined;
      const merged: HubState = wp
        ? { ...sanitized, settings: { ...sanitized.settings, customWallpaperUrl: wp } }
        : sanitized;
      lastSavedStateJson = JSON.stringify(buildSlimStateForStorage(merged));
      lastSavedWallpaper = wp ?? merged.settings.customWallpaperUrl;
      writeWarmStateMirror(merged);
      onStateUpdated(merged);
    });
  };

  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

export async function getIconCache(): Promise<Record<string, IconCacheEntry>> {
  if (memoryIconCache) return memoryIconCache;
  if (!iconCacheLoadPromise) {
    iconCacheLoadPromise = readStorageValues([ICON_CACHE_KEY]).then((res) => {
      const cleaned = cleanIconCacheData(res[ICON_CACHE_KEY]);
      memoryIconCache = cleaned;
      warmIconCache = cleaned;
      return cleaned;
    });
  }
  return iconCacheLoadPromise;
}

let iconSaveTimer: number | null = null;

export async function setCachedIcon(hostKey: string, entry: IconCacheEntry): Promise<void> {
  const cache = await getIconCache();
  cache[hostKey] = entry;
  if (warmIconCache && warmIconCache !== cache) {
    warmIconCache[hostKey] = entry;
  }
  const keys = Object.keys(cache);
  if (keys.length > 400) {
    keys
      .sort((a, b) => cache[a].updatedAt - cache[b].updatedAt)
      .slice(0, keys.length - 400)
      .forEach((k) => {
        delete cache[k];
      });
  }
  writeWarmIconMirror(cache);
  if (iconSaveTimer !== null) {
    window.clearTimeout(iconSaveTimer);
  }
  iconSaveTimer = window.setTimeout(() => {
    iconSaveTimer = null;
    if (memoryIconCache) {
      void writeStorageRecord({ [ICON_CACHE_KEY]: memoryIconCache });
    }
  }, 250);
}

export function exportHubStateJson(state: HubState): string {
  return JSON.stringify(state, null, 2);
}

export function parseImportedHubState(jsonText: string): HubState | null {
  try {
    const parsed = JSON.parse(jsonText) as unknown;
    return sanitizeHubState(parsed);
  } catch {
    return null;
  }
}
