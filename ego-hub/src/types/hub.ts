export type TileSize = '1x1' | '2x1' | '1x2' | '2x2';
export type FolderSize = '1x1' | '2x2';
export type IconMode = 'auto' | 'full' | 'light-plate' | 'dark-plate' | 'monogram';
export type PlateHint = 'full' | 'surface' | 'light';
export type ToneHint = 'normal' | 'dark-mono' | 'light-mono';

export interface SiteItem {
  id: string;
  type: 'site';
  title: string;
  url: string;
  size: TileSize;
  customIconUrl?: string;
  iconMode?: IconMode;
}

export interface FolderItem {
  id: string;
  type: 'folder';
  title: string;
  size: FolderSize;
  items: SiteItem[];
}

export type DesktopItem = SiteItem | FolderItem;

export interface PageData {
  id: string;
  items: DesktopItem[];
}

export type WallpaperId =
  | 'editorial-auto'
  | 'editorial-dark'
  | 'editorial-light'
  | 'editorial-warm'
  | 'custom';

export type GridDensity = 'compact' | 'balanced' | 'airy';
export type SearchEngineId = 'google' | 'bing' | 'baidu' | 'duckduckgo';

export interface HubSettings {
  iconSize: number;
  gridDensity: GridDensity;
  wallpaper: WallpaperId;
  customWallpaperUrl?: string;
  wallpaperBlur: number;
  wallpaperDim: number;
  showClock: boolean;
  showSearch: boolean;
  showLabels: boolean;
  openInNewTab: boolean;
  searchEngine: SearchEngineId;
}

export interface HubState {
  version: 3;
  currentPage: number;
  pages: PageData[];
  settings: HubSettings;
}

export interface IconCandidate {
  src: string;
  fullBleed: boolean;
  plateHint?: PlateHint;
  toneHint?: ToneHint;
  isTransparent?: boolean;
  width?: number;
  height?: number;
  source: string;
}

export interface IconCacheEntry {
  src: string;
  fullBleed: boolean;
  plateHint?: PlateHint;
  toneHint?: ToneHint;
  width?: number;
  height?: number;
  candidates: IconCandidate[];
  updatedAt: number;
}

export interface ResolvedFavicon {
  src: string | null;
  fullBleed: boolean;
  plateHint?: PlateHint;
  toneHint?: ToneHint;
  width?: number;
  height?: number;
  candidates: IconCandidate[];
  fromCache: boolean;
}
