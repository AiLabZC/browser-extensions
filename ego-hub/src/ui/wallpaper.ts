import { WALLPAPERS } from '../data/defaults.ts';
import type { HubSettings } from '../types/hub.ts';

export interface WallpaperController {
  el: HTMLDivElement;
  update(settings: HubSettings): void;
  destroy(): void;
}

const lightQuery: MediaQueryList | null =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;

export function applyDocumentSurface(settings: HubSettings): void {
  let surface: 'dark' | 'light' = 'dark';
  if (settings.wallpaper === 'custom') {
    surface = 'dark';
  } else {
    const wp = WALLPAPERS.find((w) => w.id === settings.wallpaper);
    if (!wp || wp.surface === 'auto') {
      surface = lightQuery?.matches ? 'light' : 'dark';
    } else {
      surface = wp.surface;
    }
  }
  const root = document.documentElement;
  if (root.getAttribute('data-surface') !== surface) {
    root.setAttribute('data-surface', surface);
  }
  if (root.getAttribute('data-wallpaper') !== settings.wallpaper) {
    root.setAttribute('data-wallpaper', settings.wallpaper);
  }
}

export function createWallpaperController(): WallpaperController {
  const layerEl = document.createElement('div');
  layerEl.className = 'wallpaper-layer';
  layerEl.setAttribute('aria-hidden', 'true');

  const canvasEl = document.createElement('div');
  canvasEl.className = 'wallpaper-canvas';
  layerEl.appendChild(canvasEl);

  const dimEl = document.createElement('div');
  dimEl.className = 'wallpaper-dim';

  let currentSettings: HubSettings | null = null;
  let lastRenderSig = '';
  let listeningMedia = false;

  const onMediaChange = () => {
    if (currentSettings && currentSettings.wallpaper === 'editorial-auto') {
      applyDocumentSurface(currentSettings);
    }
  };

  return {
    el: layerEl,
    update(settings: HubSettings) {
      currentSettings = settings;
      applyDocumentSurface(settings);

      const shouldListen = settings.wallpaper === 'editorial-auto';
      if (lightQuery && shouldListen !== listeningMedia) {
        if (shouldListen) {
          lightQuery.addEventListener('change', onMediaChange);
        } else {
          lightQuery.removeEventListener('change', onMediaChange);
        }
        listeningMedia = shouldListen;
      }

      const isCustom = settings.wallpaper === 'custom' && Boolean(settings.customWallpaperUrl);
      const sig = isCustom
        ? `c|${settings.customWallpaperUrl}|${settings.wallpaperBlur}|${settings.wallpaperDim}`
        : `p|${settings.wallpaper}`;
      if (sig === lastRenderSig) return;
      lastRenderSig = sig;

      if (isCustom) {
        canvasEl.style.backgroundColor = '';
        canvasEl.style.backgroundImage = `url("${settings.customWallpaperUrl}")`;
        canvasEl.style.filter = settings.wallpaperBlur > 0 ? `blur(${settings.wallpaperBlur}px)` : '';
        canvasEl.style.transform = settings.wallpaperBlur > 0 ? 'scale(1.06)' : '';
        if (settings.wallpaperDim > 0) {
          dimEl.style.opacity = String(Math.min(0.65, settings.wallpaperDim / 100));
          if (dimEl.parentNode !== layerEl) layerEl.appendChild(dimEl);
        } else if (dimEl.parentNode === layerEl) {
          layerEl.removeChild(dimEl);
        }
      } else {
        canvasEl.style.backgroundImage = '';
        canvasEl.style.filter = '';
        canvasEl.style.transform = '';
        canvasEl.style.backgroundColor = 'var(--bg-canvas)';
        if (dimEl.parentNode === layerEl) {
          layerEl.removeChild(dimEl);
        }
      }
    },
    destroy() {
      if (lightQuery && listeningMedia) {
        lightQuery.removeEventListener('change', onMediaChange);
        listeningMedia = false;
      }
    },
  };
}
