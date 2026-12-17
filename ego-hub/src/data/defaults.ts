import type { HubSettings, HubState, SearchEngineId, WallpaperId } from '../types/hub';

export interface WallpaperPreset {
  id: Exclude<WallpaperId, 'custom'>;
  name: string;
  surface: 'auto' | 'dark' | 'light';
  swatches: [string, string];
  background: string;
}

export const WALLPAPERS: WallpaperPreset[] = [
  {
    id: 'editorial-auto',
    name: '跟随系统',
    surface: 'auto',
    swatches: ['#191918', '#ff977d'],
    background: '#191918',
  },
  {
    id: 'editorial-dark',
    name: '深色',
    surface: 'dark',
    swatches: ['#191918', '#31312e'],
    background: '#191918',
  },
  {
    id: 'editorial-light',
    name: '浅色',
    surface: 'light',
    swatches: ['#fdfdfc', '#ca3214'],
    background: '#fdfdfc',
  },
  {
    id: 'editorial-warm',
    name: '暖砂',
    surface: 'light',
    swatches: ['#f1f0ef', '#63635e'],
    background: '#f1f0ef',
  },
];

export const SEARCH_ENGINES: Record<
  SearchEngineId,
  { id: SearchEngineId; name: string; buildUrl: (query: string) => string; placeholder: string }
> = {
  google: {
    id: 'google',
    name: 'Google',
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    placeholder: '搜索…',
  },
  bing: {
    id: 'bing',
    name: 'Bing',
    buildUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    placeholder: '搜索…',
  },
  baidu: {
    id: 'baidu',
    name: '百度',
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
    placeholder: '搜索…',
  },
  duckduckgo: {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    buildUrl: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    placeholder: '搜索…',
  },
};

export const DEFAULT_SETTINGS: HubSettings = {
  iconSize: 72,
  gridDensity: 'balanced',
  wallpaper: 'editorial-auto',
  wallpaperBlur: 0,
  wallpaperDim: 0,
  showClock: false,
  showSearch: false,
  showLabels: true,
  openInNewTab: false,
  searchEngine: 'google',
};

export function createUid(prefix = 'item'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createDefaultState(): HubState {
  return {
    version: 3,
    currentPage: 0,
    pages: [
      {
        id: 'page_main',
        items: [
          {
            id: 'site_github',
            type: 'site',
            title: 'GitHub',
            url: 'https://github.com',
            size: '2x1',
            iconMode: 'auto',
          },
          {
            id: 'site_bilibili',
            type: 'site',
            title: '哔哩哔哩',
            url: 'https://www.bilibili.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_youtube',
            type: 'site',
            title: 'YouTube',
            url: 'https://www.youtube.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_deepseek',
            type: 'site',
            title: 'DeepSeek',
            url: 'https://chat.deepseek.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_chatgpt',
            type: 'site',
            title: 'ChatGPT',
            url: 'https://chatgpt.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_figma',
            type: 'site',
            title: 'Figma',
            url: 'https://www.figma.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_notion',
            type: 'site',
            title: 'Notion',
            url: 'https://www.notion.so',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_zhihu',
            type: 'site',
            title: '知乎',
            url: 'https://www.zhihu.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_linear',
            type: 'site',
            title: 'Linear',
            url: 'https://linear.app',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_google',
            type: 'site',
            title: 'Google',
            url: 'https://www.google.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_claude',
            type: 'site',
            title: 'Claude',
            url: 'https://claude.ai',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_spotify',
            type: 'site',
            title: 'Spotify',
            url: 'https://open.spotify.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'site_x',
            type: 'site',
            title: 'X',
            url: 'https://x.com',
            size: '1x1',
            iconMode: 'auto',
          },
          {
            id: 'folder_tools',
            type: 'folder',
            title: '常用工具',
            size: '1x1',
            items: [
              {
                id: 'site_mdn',
                type: 'site',
                title: 'MDN',
                url: 'https://developer.mozilla.org',
                size: '1x1',
                iconMode: 'auto',
              },
              {
                id: 'site_vercel',
                type: 'site',
                title: 'Vercel',
                url: 'https://vercel.com',
                size: '1x1',
                iconMode: 'auto',
              },
              {
                id: 'site_cloudflare',
                type: 'site',
                title: 'Cloudflare',
                url: 'https://dash.cloudflare.com',
                size: '1x1',
                iconMode: 'auto',
              },
              {
                id: 'site_excalidraw',
                type: 'site',
                title: 'Excalidraw',
                url: 'https://excalidraw.com',
                size: '1x1',
                iconMode: 'auto',
              },
            ],
          },
        ],
      },
    ],
    settings: { ...DEFAULT_SETTINGS },
  };
}
