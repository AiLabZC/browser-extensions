import { getIconCache, getWarmIconCacheSync, setCachedIcon } from '../storage/hubStorage.ts';
import type { IconCandidate, PlateHint, ResolvedFavicon, ToneHint } from '../types/hub';

const faviconListeners = new Map<string, Set<() => void>>();

function getFaviconListenerKey(rawUrl: string): string {
  const info = normalizeUrl(rawUrl);
  return info ? info.hostname : rawUrl.trim().toLowerCase();
}

export function subscribeFaviconUpdate(rawUrl: string, callback: () => void): () => void {
  const key = getFaviconListenerKey(rawUrl);
  let set = faviconListeners.get(key);
  if (!set) {
    set = new Set();
    faviconListeners.set(key, set);
  }
  set.add(callback);
  return () => {
    const existing = faviconListeners.get(key);
    if (!existing) return;
    existing.delete(callback);
    if (existing.size === 0) {
      faviconListeners.delete(key);
    }
  };
}

export function notifyFaviconUpdated(rawUrl: string): void {
  const key = getFaviconListenerKey(rawUrl);
  const listeners = faviconListeners.get(key);
  if (!listeners) return;
  for (const cb of [...listeners]) {
    cb();
  }
}

export function getCachedIconSync(rawUrl: string): ResolvedFavicon | null {
  const info = normalizeUrl(rawUrl);
  if (!info) return null;
  const cache = getWarmIconCacheSync();
  const cached = cache[info.hostname];
  if (!cached || !cached.src) return null;
  const cachedMinDim = Math.min(cached.width ?? 128, cached.height ?? 128);
  const isLowResStale = cachedMinDim < 96 && Date.now() - cached.updatedAt > 60_000;
  if (isLowResStale) return null;
  return {
    src: cached.src,
    fullBleed: cached.fullBleed,
    plateHint: cached.plateHint,
    toneHint: cached.toneHint,
    width: cached.width,
    height: cached.height,
    candidates: cached.candidates ?? [],
    fromCache: true,
  };
}

export interface NormalizedUrlInfo {
  url: string;
  origin: string;
  hostname: string;
}

const KNOWN_TITLES: Record<string, string> = {
  'github.com': 'GitHub',
  'www.github.com': 'GitHub',
  'bilibili.com': '哔哩哔哩',
  'www.bilibili.com': '哔哩哔哩',
  'youtube.com': 'YouTube',
  'www.youtube.com': 'YouTube',
  'google.com': 'Google',
  'www.google.com': 'Google',
  'gemini.google.com': 'Gemini',
  'mail.google.com': 'Gmail',
  'chat.deepseek.com': 'DeepSeek',
  'deepseek.com': 'DeepSeek',
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'figma.com': 'Figma',
  'www.figma.com': 'Figma',
  'notion.so': 'Notion',
  'www.notion.so': 'Notion',
  'zhihu.com': '知乎',
  'www.zhihu.com': '知乎',
  'x.com': 'X',
  'twitter.com': 'X',
  'linear.app': 'Linear',
  'vercel.com': 'Vercel',
  'dash.cloudflare.com': 'Cloudflare',
  'cloudflare.com': 'Cloudflare',
  'developer.mozilla.org': 'MDN',
  'excalidraw.com': 'Excalidraw',
  'react.dev': 'React',
  'nextjs.org': 'Next.js',
  'tailwindcss.com': 'Tailwind CSS',
  'v2ex.com': 'V2EX',
  'www.v2ex.com': 'V2EX',
  'juejin.cn': '掘金',
  'xiaohongshu.com': '小红书',
  'www.xiaohongshu.com': '小红书',
  'weibo.com': '微博',
  'douban.com': '豆瓣',
  'www.douban.com': '豆瓣',
  'taobao.com': '淘宝',
  'jd.com': '京东',
  'yuque.com': '语雀',
  'www.yuque.com': '语雀',
  'feishu.cn': '飞书',
  'www.feishu.cn': '飞书',
  'reddit.com': 'Reddit',
  'www.reddit.com': 'Reddit',
  'stackoverflow.com': 'Stack Overflow',
  'dribbble.com': 'Dribbble',
  'spotify.com': 'Spotify',
  'open.spotify.com': 'Spotify',
  'music.youtube.com': 'YouTube Music',
};

const MONOGRAM_PALETTES: Array<[string, string]> = [
  ['#3b3a37', '#222221'],
  ['#4a352c', '#2b1e19'],
  ['#2d3f35', '#1b2620'],
  ['#333a44', '#1f242b'],
  ['#493d32', '#2c251f'],
  ['#3e4036', '#252620'],
];

const SHARED_MULTI_TENANT_HOSTS = new Set([
  'github.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'blogspot.com',
  'wordpress.com',
  'appspot.com',
  'herokuapp.com',
  'notion.site',
  'feishu.cn',
]);

const CC_SECOND_LEVEL = new Set([
  'co.uk',
  'com.cn',
  'org.cn',
  'net.cn',
  'com.au',
  'co.jp',
  'com.tw',
  'com.hk',
]);

export function normalizeUrl(raw: string): NormalizedUrlInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed);
  const candidate = hasProtocol
    ? trimmed
    : /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
      return null;
    }
    return {
      url: parsed.href,
      origin: parsed.origin,
      hostname: parsed.hostname.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function formatDisplayHost(rawUrl: string): string {
  const info = normalizeUrl(rawUrl);
  if (!info) return rawUrl;
  return info.hostname.replace(/^www\./, '');
}

export function getRootDomain(hostname: string): string | null {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return null;

  for (const platform of SHARED_MULTI_TENANT_HOSTS) {
    if (clean === platform || clean.endsWith(`.${platform}`)) {
      return null;
    }
  }

  const lastTwo = parts.slice(-2).join('.');
  const root =
    CC_SECOND_LEVEL.has(lastTwo) && parts.length >= 4
      ? parts.slice(-3).join('.')
      : lastTwo;

  return root !== clean ? root : null;
}

export function suggestTitleFromUrl(rawUrl: string): string {
  const info = normalizeUrl(rawUrl);
  if (!info) return '';
  if (KNOWN_TITLES[info.hostname]) {
    return KNOWN_TITLES[info.hostname];
  }
  const cleanHost = info.hostname.replace(/^www\./, '');
  const parts = cleanHost.split('.');
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  if (!core) return cleanHost;
  return core.charAt(0).toUpperCase() + core.slice(1);
}

export function getMonogramInfo(title: string, rawUrl: string): {
  letters: string;
  gradient: [string, string];
} {
  const cleanedTitle = title.trim() || formatDisplayHost(rawUrl) || '?';
  const isCjk = /[\u4e00-\u9fff]/.test(cleanedTitle.charAt(0));
  const letters = isCjk
    ? cleanedTitle.slice(0, 1)
    : cleanedTitle
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w.charAt(0).toUpperCase())
        .join('') || cleanedTitle.slice(0, 2).toUpperCase();

  let hash = 0;
  const seed = formatDisplayHost(rawUrl) || cleanedTitle;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const gradient = MONOGRAM_PALETTES[hash % MONOGRAM_PALETTES.length];
  return { letters, gradient };
}

type SourceKind =
  | 'apple-touch'
  | 'google-cdn'
  | 'icon-horse'
  | 'favicon-im'
  | 'fallback'
  | 'browser-cache';

interface ProbeCandidate extends IconCandidate {
  sourceKind: SourceKind;
  minWidth: number;
  priority: number;
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.local') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname)
  );
}

function deduplicateCandidates(list: ProbeCandidate[]): ProbeCandidate[] {
  const seen = new Set<string>();
  const unique: ProbeCandidate[] = [];
  for (const item of list) {
    if (!seen.has(item.src)) {
      seen.add(item.src);
      unique.push(item);
    }
  }
  return unique;
}

function buildWave1Candidates(info: NormalizedUrlInfo): ProbeCandidate[] {
  const list: ProbeCandidate[] = [];

  if (isLocalHost(info.hostname)) {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      list.push({
        src: `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(info.url)}&size=128`,
        fullBleed: false,
        plateHint: 'surface',
        source: '浏览器缓存',
        sourceKind: 'browser-cache',
        minWidth: 16,
        priority: 1,
      });
    }
    list.push(
      {
        src: `${info.origin}/apple-touch-icon.png`,
        fullBleed: true,
        plateHint: 'surface',
        source: 'Apple Touch',
        sourceKind: 'apple-touch',
        minWidth: 32,
        priority: 2,
      },
      {
        src: `${info.origin}/favicon.ico`,
        fullBleed: false,
        plateHint: 'surface',
        source: 'Favicon',
        sourceKind: 'fallback',
        minWidth: 16,
        priority: 3,
      },
    );
    return deduplicateCandidates(list);
  }

  list.push(
    {
      src: `${info.origin}/apple-touch-icon.png`,
      fullBleed: true,
      plateHint: 'surface',
      source: 'Apple Touch',
      sourceKind: 'apple-touch',
      minWidth: 96,
      priority: 1,
    },
    {
      src: `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(info.origin)}&size=256`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'Google HD',
      sourceKind: 'google-cdn',
      minWidth: 32,
      priority: 2,
    },
    {
      src: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(info.hostname)}&sz=256`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'Google S2',
      sourceKind: 'google-cdn',
      minWidth: 32,
      priority: 3,
    },
    {
      src: `https://icon.horse/icon/${encodeURIComponent(info.hostname)}`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'Icon Horse',
      sourceKind: 'icon-horse',
      minWidth: 64,
      priority: 4,
    },
    {
      src: `https://favicon.im/${encodeURIComponent(info.hostname)}?larger=true`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'Favicon.im',
      sourceKind: 'favicon-im',
      minWidth: 64,
      priority: 5,
    },
  );

  const rootDomain = getRootDomain(info.hostname);
  if (rootDomain) {
    list.push(
      {
        src: `https://icon.horse/icon/${encodeURIComponent(rootDomain)}`,
        fullBleed: false,
        plateHint: 'surface',
        source: 'Icon Horse (主域)',
        sourceKind: 'icon-horse',
        minWidth: 64,
        priority: 6,
      },
      {
        src: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(rootDomain)}&sz=256`,
        fullBleed: false,
        plateHint: 'surface',
        source: 'Google S2 (主域)',
        sourceKind: 'google-cdn',
        minWidth: 32,
        priority: 6,
      },
    );
  }

  return deduplicateCandidates(list);
}

function buildWave2Candidates(info: NormalizedUrlInfo): ProbeCandidate[] {
  if (isLocalHost(info.hostname)) {
    return [];
  }

  const list: ProbeCandidate[] = [
    {
      src: `https://icons.duckduckgo.com/ip3/${encodeURIComponent(info.hostname)}.ico`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'DuckDuckGo',
      sourceKind: 'fallback',
      minWidth: 16,
      priority: 7,
    },
    {
      src: `${info.origin}/favicon.ico`,
      fullBleed: false,
      plateHint: 'surface',
      source: 'Favicon',
      sourceKind: 'fallback',
      minWidth: 16,
      priority: 8,
    },
  ];

  if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
    list.push({
      src: `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(info.url)}&size=128`,
      fullBleed: false,
      plateHint: 'surface',
      source: '浏览器缓存',
      sourceKind: 'browser-cache',
      minWidth: 16,
      priority: 9,
      isTransparent: false,
    });
  }

  return deduplicateCandidates(list);
}

let sharedAnalysisCanvas: HTMLCanvasElement | null = null;
let sharedAnalysisCtx: CanvasRenderingContext2D | null = null;

function getAnalysisContext(): CanvasRenderingContext2D | null {
  if (!sharedAnalysisCanvas) {
    sharedAnalysisCanvas = document.createElement('canvas');
    sharedAnalysisCanvas.width = 16;
    sharedAnalysisCanvas.height = 16;
    sharedAnalysisCtx = sharedAnalysisCanvas.getContext('2d', { willReadFrequently: true });
  }
  return sharedAnalysisCtx;
}

function analyzeIconCanvas(
  img: HTMLImageElement,
  sourceKind: SourceKind,
): {
  plateHint: PlateHint;
  fullBleed: boolean;
  isTransparent: boolean;
  toneHint: ToneHint;
  reject?: boolean;
} | null {
  try {
    const ctx = getAnalysisContext();
    if (!ctx) return null;
    ctx.clearRect(0, 0, 16, 16);
    ctx.drawImage(img, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;

    let lumSum = 0;
    let visibleCount = 0;
    let minLum = 255;
    let maxLum = 0;
    let maxChroma = 0;
    let brightCount = 0;
    let darkCount = 0;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > 40) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lumSum += lum;
        visibleCount += 1;
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
        if (lum > 180) brightCount += 1;
        if (lum < 75) darkCount += 1;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma > maxChroma) maxChroma = chroma;
      }
    }

    // Reject Chromium's flat mid-grey default globe returned by _favicon for unvisited domains.
    if (
      sourceKind === 'browser-cache' &&
      visibleCount > 0 &&
      maxChroma <= 22 &&
      minLum > 90 &&
      maxLum < 210 &&
      maxLum - minLum <= 35
    ) {
      return {
        plateHint: 'surface',
        fullBleed: false,
        isTransparent: false,
        toneHint: 'normal',
        reject: true,
      };
    }

    const cornerIndices = [
      0, // (0, 0)
      15 * 4, // (15, 0)
      15 * 16 * 4, // (0, 15)
      (15 * 16 + 15) * 4, // (15, 15)
    ];
    const allCornersOpaque = cornerIndices.every((idx) => data[idx + 3] >= 210);
    const allCornersTransparent = cornerIndices.every((idx) => data[idx + 3] <= 40);
    const avgLum = visibleCount > 0 ? lumSum / visibleCount : 255;

    // Reject icon.horse's generic #e2e2e2 grey monogram placeholder square.
    if (sourceKind === 'icon-horse' && allCornersOpaque) {
      const cornersArePlaceholderGrey = cornerIndices.every((idx) => {
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const c = Math.max(r, g, b) - Math.min(r, g, b);
        return c <= 10 && r >= 214 && r <= 238 && g >= 214 && g <= 238 && b >= 214 && b <= 238;
      });
      if (cornersArePlaceholderGrey && maxChroma <= 14 && avgLum > 192) {
        return {
          plateHint: 'surface',
          fullBleed: true,
          isTransparent: false,
          toneHint: 'normal',
          reject: true,
        };
      }
    }

    const brightRatio = visibleCount > 0 ? brightCount / visibleCount : 0;
    const darkRatio = visibleCount > 0 ? darkCount / visibleCount : 0;

    let toneHint: ToneHint = 'normal';
    if (allCornersTransparent && maxChroma <= 28 && avgLum < 75 && brightRatio < 0.08) {
      toneHint = 'dark-mono';
    } else if (allCornersTransparent && maxChroma <= 28 && avgLum > 185 && darkRatio < 0.08) {
      toneHint = 'light-mono';
    }

    return {
      fullBleed: allCornersOpaque,
      isTransparent: allCornersTransparent,
      plateHint: allCornersOpaque ? 'full' : 'surface',
      toneHint,
    };
  } catch {
    return null;
  }
}

function loadRawImage(src: string, useCors: boolean, timeoutMs: number): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    if (useCors) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;

    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

const MAX_CONCURRENT_HOSTS = 10;
let activeHostTasks = 0;
const waitingHostTasks: Array<() => void> = [];

function withConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeHostTasks += 1;
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeHostTasks -= 1;
          const next = waitingHostTasks.shift();
          if (next) next();
        });
    };
    if (activeHostTasks < MAX_CONCURRENT_HOSTS) {
      run();
    } else {
      waitingHostTasks.push(run);
    }
  });
}

const MAX_ICON_HORSE_CONCURRENT = 4;
let activeIconHorseTasks = 0;
const waitingIconHorseTasks: Array<() => void> = [];

function withIconHorseLimit<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeIconHorseTasks += 1;
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeIconHorseTasks -= 1;
          const next = waitingIconHorseTasks.shift();
          if (next) next();
        });
    };
    if (activeIconHorseTasks < MAX_ICON_HORSE_CONCURRENT) {
      run();
    } else {
      waitingIconHorseTasks.push(run);
    }
  });
}

async function probeImage(candidate: ProbeCandidate, timeoutMs = 4200): Promise<ProbeCandidate | null> {
  if (candidate.sourceKind === 'icon-horse' || candidate.sourceKind === 'browser-cache') {
    const corsImg =
      candidate.sourceKind === 'icon-horse'
        ? await withIconHorseLimit(() => loadRawImage(candidate.src, true, 5500))
        : await loadRawImage(candidate.src, true, 1200);
    if (!corsImg) {
      return null;
    }
    if (corsImg.naturalWidth < candidate.minWidth || corsImg.naturalHeight < candidate.minWidth) {
      return null;
    }
    const analysis = analyzeIconCanvas(corsImg, candidate.sourceKind);
    if (analysis?.reject) {
      return null;
    }
    return {
      ...candidate,
      width: corsImg.naturalWidth,
      height: corsImg.naturalHeight,
      fullBleed: analysis ? analysis.fullBleed : candidate.fullBleed,
      plateHint: analysis ? analysis.plateHint : 'surface',
      isTransparent: analysis ? analysis.isTransparent : false,
      toneHint: analysis ? analysis.toneHint : 'normal',
    };
  }

  const plainImg = await loadRawImage(candidate.src, false, timeoutMs);
  if (!plainImg || plainImg.naturalWidth < candidate.minWidth || plainImg.naturalHeight < candidate.minWidth) {
    return null;
  }
  return {
    ...candidate,
    width: plainImg.naturalWidth,
    height: plainImg.naturalHeight,
    plateHint: 'surface',
    isTransparent: false,
    toneHint: 'normal',
  };
}

function scoreCandidate(c: ProbeCandidate): number {
  const minDim = Math.min(c.width ?? 0, c.height ?? 0);
  const effectiveDim = Math.min(minDim, 256);
  let score = effectiveDim * 10;
  if (minDim >= 180) score += 1000;
  else if (minDim >= 128) score += 650;
  else if (minDim >= 96) score += 400;
  else if (minDim >= 64) score += 200;
  if (minDim >= 144 && c.isTransparent) score += 320;
  score += Math.max(0, 40 - c.priority * 4);
  return score;
}

function toCleanCandidate(c: ProbeCandidate): IconCandidate {
  return {
    src: c.src,
    fullBleed: c.fullBleed,
    plateHint: c.plateHint,
    toneHint: c.toneHint,
    isTransparent: c.isTransparent,
    width: c.width,
    height: c.height,
    source: c.source,
  };
}

const inFlightResolutions = new Map<string, Promise<ResolvedFavicon>>();

function probeFastProgressive(
  probeList: ProbeCandidate[],
  onPreliminary?: (res: ResolvedFavicon) => void,
): Promise<ProbeCandidate[]> {
  const uniqueProbes = deduplicateCandidates(probeList);
  if (uniqueProbes.length === 0) {
    return Promise.resolve([]);
  }

  return new Promise((resolve) => {
    const passing: ProbeCandidate[] = [];
    const seenSrcs = new Set<string>();
    let completed = 0;
    let settled = false;
    let settleTimer: number | null = null;
    let timerMode: 'short' | 'medium' | null = null;
    let lastEmittedSrc: string | null = null;
    let lastEmittedScore = -1;

    const finalize = () => {
      if (settled) return;
      settled = true;
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      passing.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
      resolve([...passing]);
    };

    const scheduleGrace = (bestMinDim: number) => {
      if (bestMinDim < 128) {
        return;
      }
      const wantShort = bestMinDim >= 180;
      if (settleTimer !== null) {
        if (wantShort && timerMode === 'medium') {
          window.clearTimeout(settleTimer);
          settleTimer = null;
          timerMode = null;
        } else {
          return;
        }
      }
      timerMode = wantShort ? 'short' : 'medium';
      settleTimer = window.setTimeout(finalize, wantShort ? 750 : 1500);
    };

    uniqueProbes.forEach((candidate) => {
      probeImage(candidate).then((hit) => {
        completed += 1;
        if (settled) return;

        if (hit && !seenSrcs.has(hit.src)) {
          seenSrcs.add(hit.src);
          passing.push(hit);
          passing.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

          const best = passing[0];
          const bestScore = scoreCandidate(best);
          const bestMinDim = Math.min(best.width ?? 0, best.height ?? 0);

          if (onPreliminary && (best.src !== lastEmittedSrc || bestScore > lastEmittedScore)) {
            lastEmittedSrc = best.src;
            lastEmittedScore = bestScore;
            onPreliminary({
              src: best.src,
              fullBleed: best.fullBleed,
              plateHint: best.plateHint,
              toneHint: best.toneHint,
              width: best.width,
              height: best.height,
              candidates: passing.map(toCleanCandidate),
              fromCache: false,
            });
          }

          scheduleGrace(bestMinDim);
        }

        if (completed === uniqueProbes.length) {
          finalize();
        }
      });
    });
  });
}

export async function resolveFavicon(
  rawUrl: string,
  options?: {
    forceRefresh?: boolean;
    onPreliminary?: (res: ResolvedFavicon) => void;
  },
): Promise<ResolvedFavicon> {
  const info = normalizeUrl(rawUrl);
  if (!info) {
    return { src: null, fullBleed: false, candidates: [], fromCache: false };
  }

  const hostKey = info.hostname;
  if (!options?.forceRefresh) {
    const cache = await getIconCache();
    const cached = cache[hostKey];
    const cachedMinDim = cached ? Math.min(cached.width ?? 128, cached.height ?? 128) : 0;
    const isLowResStale = Boolean(cached && cachedMinDim < 96 && Date.now() - cached.updatedAt > 60_000);
    if (cached && cached.src && !isLowResStale) {
      return {
        src: cached.src,
        fullBleed: cached.fullBleed,
        plateHint: cached.plateHint,
        toneHint: cached.toneHint,
        width: cached.width,
        height: cached.height,
        candidates: cached.candidates ?? [],
        fromCache: true,
      };
    }
  }

  const existing = !options?.forceRefresh ? inFlightResolutions.get(hostKey) : undefined;
  if (existing) {
    return existing;
  }

  const task = withConcurrencyLimit(async (): Promise<ResolvedFavicon> => {
    const wave1 = buildWave1Candidates(info);
    let passing = await probeFastProgressive(wave1, options?.onPreliminary);

    if (passing.length === 0) {
      const wave2 = buildWave2Candidates(info);
      if (wave2.length > 0) {
        passing = await probeFastProgressive(wave2, options?.onPreliminary);
      }
    }

    if (passing.length === 0) {
      await new Promise((r) => window.setTimeout(r, 350));
      const combined = deduplicateCandidates([...wave1, ...buildWave2Candidates(info)]);
      passing = await probeFastProgressive(combined, options?.onPreliminary);
    }

    if (passing.length === 0) {
      return { src: null, fullBleed: false, candidates: [], fromCache: false };
    }

    const dedupedPassing: ProbeCandidate[] = [];
    const seen = new Set<string>();
    for (const item of passing) {
      if (!seen.has(item.src)) {
        seen.add(item.src);
        dedupedPassing.push(item);
      }
    }

    const best = dedupedPassing[0];
    const cleanCandidates: IconCandidate[] = dedupedPassing.map(toCleanCandidate);

    await setCachedIcon(hostKey, {
      src: best.src,
      fullBleed: best.fullBleed,
      plateHint: best.plateHint,
      toneHint: best.toneHint,
      width: best.width,
      height: best.height,
      candidates: cleanCandidates,
      updatedAt: Date.now(),
    });
    notifyFaviconUpdated(rawUrl);

    return {
      src: best.src,
      fullBleed: best.fullBleed,
      plateHint: best.plateHint,
      toneHint: best.toneHint,
      width: best.width,
      height: best.height,
      candidates: cleanCandidates,
      fromCache: false,
    };
  }).finally(() => {
    inFlightResolutions.delete(hostKey);
  });

  inFlightResolutions.set(hostKey, task);
  return task;
}
