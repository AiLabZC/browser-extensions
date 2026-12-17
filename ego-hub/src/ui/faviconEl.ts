import type { IconCandidate, IconMode, ToneHint } from '../types/hub.ts';
import {
  getCachedIconSync,
  getMonogramInfo,
  resolveFavicon,
  subscribeFaviconUpdate,
} from '../utils/favicon.ts';

export interface FaviconOpts {
  url: string;
  title: string;
  customIconUrl?: string;
  iconMode?: IconMode;
  fontSize?: number;
  compact?: boolean;
}

export interface FaviconHandle {
  el: HTMLDivElement;
  update(next: FaviconOpts): void;
  destroy(): void;
}

export function createFaviconEl(initial: FaviconOpts): FaviconHandle {
  const frameEl = document.createElement('div');
  const shimmerEl = document.createElement('div');
  shimmerEl.className = 'favicon-shimmer';

  const imgEl = document.createElement('img');
  imgEl.loading = 'eager';
  imgEl.draggable = false;
  imgEl.referrerPolicy = 'no-referrer';

  const monoEl = document.createElement('span');
  monoEl.className = 'favicon-monogram';

  let opts: FaviconOpts = { ...initial };
  let resolvedSrc: string | null = null;
  let candidates: IconCandidate[] = [];
  let candidateIndex = 0;
  let activeToneHint: ToneHint = 'normal';
  let loading = false;
  let imgLoaded = false;
  let imgFailed = false;
  let autoRetryUsed = false;
  let forceNextRefresh = false;
  let unsubFavicon: (() => void) | null = null;
  let retryTimer: number | null = null;
  let resolveSeq = 0;
  let destroyed = false;

  const clearPendingResolve = () => {
    resolveSeq += 1;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const renderDom = () => {
    const mode = opts.iconMode ?? 'auto';
    const fontSize = opts.fontSize ?? 24;
    const compact = Boolean(opts.compact);
    const showMonogram = mode === 'monogram' || (!loading && (!resolvedSrc || imgFailed));

    if (showMonogram) {
      frameEl.className = compact
        ? 'favicon-frame is-unified-plate is-compact'
        : 'favicon-frame is-unified-plate';
      const monogram = getMonogramInfo(opts.title, opts.url);
      monoEl.textContent = monogram.letters;
      monoEl.style.fontSize = `${Math.max(12, Math.round(fontSize))}px`;
      if (shimmerEl.parentNode === frameEl) frameEl.removeChild(shimmerEl);
      if (imgEl.parentNode === frameEl) frameEl.removeChild(imgEl);
      if (monoEl.parentNode !== frameEl) frameEl.appendChild(monoEl);
      return;
    }

    if (monoEl.parentNode === frameEl) frameEl.removeChild(monoEl);

    const plateClass =
      mode === 'full'
        ? 'is-full-plate'
        : mode === 'light-plate'
          ? 'is-light-plate'
          : mode === 'dark-plate'
            ? 'is-dark-plate'
            : 'is-unified-plate';

    frameEl.className = compact
      ? `favicon-frame ${plateClass} is-compact`
      : `favicon-frame ${plateClass}`;

    if (loading) {
      if (shimmerEl.parentNode !== frameEl) frameEl.appendChild(shimmerEl);
    } else if (shimmerEl.parentNode === frameEl) {
      frameEl.removeChild(shimmerEl);
    }

    if (resolvedSrc && !imgFailed) {
      const effectiveFull = mode === 'full';
      const toneClass = effectiveFull
        ? ''
        : mode === 'light-plate'
          ? activeToneHint === 'light-mono'
            ? 'is-light-mono'
            : ''
          : mode === 'dark-plate'
            ? activeToneHint === 'dark-mono'
              ? 'is-dark-mono'
              : ''
            : activeToneHint === 'dark-mono'
              ? 'is-dark-mono'
              : activeToneHint === 'light-mono'
                ? 'is-light-mono'
                : '';

      if (imgEl.getAttribute('src') !== resolvedSrc) {
        imgLoaded = false;
        imgEl.setAttribute('src', resolvedSrc);
      }
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        imgLoaded = true;
      }
      if (imgEl.alt !== opts.title) {
        imgEl.alt = opts.title;
      }

      let cls = 'favicon-img';
      if (effectiveFull) cls += ' is-full';
      if (toneClass) cls += ` ${toneClass}`;
      if (imgLoaded) cls += ' is-loaded';
      imgEl.className = cls;

      if (imgEl.parentNode !== frameEl) frameEl.appendChild(imgEl);
    } else if (imgEl.parentNode === frameEl) {
      frameEl.removeChild(imgEl);
    }
  };

  const startResolve = () => {
    clearPendingResolve();
    const mySeq = resolveSeq;
    const mode = opts.iconMode ?? 'auto';
    const trimmedCustom = opts.customIconUrl?.trim() ?? '';

    if (mode === 'monogram') {
      resolvedSrc = null;
      candidates = [];
      candidateIndex = 0;
      activeToneHint = 'normal';
      loading = false;
      imgFailed = false;
      renderDom();
      return;
    }

    if (trimmedCustom) {
      if (resolvedSrc !== trimmedCustom) {
        imgLoaded = false;
      }
      resolvedSrc = trimmedCustom;
      candidates = [];
      candidateIndex = 0;
      activeToneHint = 'normal';
      loading = false;
      imgFailed = false;
      renderDom();
      return;
    }

    const shouldForce = forceNextRefresh;
    forceNextRefresh = false;

    // Synchronous Frame-0 warm cache hit avoids shimmer completely.
    if (!shouldForce) {
      const warmHit = getCachedIconSync(opts.url);
      if (warmHit && warmHit.src) {
        candidates = warmHit.candidates;
        candidateIndex = 0;
        resolvedSrc = warmHit.src;
        activeToneHint = warmHit.toneHint ?? warmHit.candidates[0]?.toneHint ?? 'normal';
        loading = false;
        imgFailed = false;
        renderDom();
        return;
      }
    }

    if (!resolvedSrc) {
      loading = true;
      imgLoaded = false;
    }
    imgFailed = false;
    renderDom();

    const targetUrl = opts.url;
    void resolveFavicon(targetUrl, {
      forceRefresh: shouldForce,
      onPreliminary: (res) => {
        if (destroyed || mySeq !== resolveSeq || !res.src) return;
        candidates = res.candidates;
        candidateIndex = 0;
        resolvedSrc = res.src;
        activeToneHint = res.toneHint ?? res.candidates[0]?.toneHint ?? 'normal';
        imgFailed = false;
        loading = false;
        renderDom();
      },
    }).then((res) => {
      if (destroyed || mySeq !== resolveSeq) return;

      if (!res.src && !autoRetryUsed) {
        autoRetryUsed = true;
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          if (destroyed || mySeq !== resolveSeq) return;
          void resolveFavicon(targetUrl, { forceRefresh: true }).then((retried) => {
            if (destroyed || mySeq !== resolveSeq) return;
            candidates = retried.candidates;
            candidateIndex = 0;
            resolvedSrc = retried.src;
            activeToneHint = retried.toneHint ?? retried.candidates[0]?.toneHint ?? 'normal';
            imgFailed = !retried.src;
            loading = false;
            renderDom();
          });
        }, 1600);
        return;
      }

      candidates = res.candidates;
      candidateIndex = 0;
      resolvedSrc = res.src;
      activeToneHint = res.toneHint ?? res.candidates[0]?.toneHint ?? 'normal';
      imgFailed = !res.src;
      loading = false;
      renderDom();
    });
  };

  imgEl.addEventListener('load', () => {
    if (destroyed) return;
    imgLoaded = true;
    imgEl.classList.add('is-loaded');
  });

  imgEl.addEventListener('error', () => {
    if (destroyed) return;
    const nextIdx = candidateIndex + 1;
    if (nextIdx < candidates.length) {
      const nextCandidate = candidates[nextIdx];
      candidateIndex = nextIdx;
      resolvedSrc = nextCandidate.src;
      activeToneHint = nextCandidate.toneHint ?? 'normal';
      imgFailed = false;
      renderDom();
      return;
    }

    if (!opts.customIconUrl?.trim() && !autoRetryUsed) {
      autoRetryUsed = true;
      forceNextRefresh = true;
      loading = true;
      imgFailed = false;
      startResolve();
      return;
    }

    imgFailed = true;
    renderDom();
  });

  const bindSubscription = (targetUrl: string) => {
    if (unsubFavicon) {
      unsubFavicon();
      unsubFavicon = null;
    }
    unsubFavicon = subscribeFaviconUpdate(targetUrl, () => {
      if (destroyed) return;
      forceNextRefresh = false;
      autoRetryUsed = false;
      startResolve();
    });
  };

  bindSubscription(opts.url);
  startResolve();

  return {
    el: frameEl,
    update(next: FaviconOpts) {
      const prevUrl = opts.url;
      const prevCustom = opts.customIconUrl ?? '';
      const prevMode = opts.iconMode ?? 'auto';
      const nextCustom = next.customIconUrl ?? '';
      const nextMode = next.iconMode ?? 'auto';

      opts = { ...next };

      if (prevUrl !== next.url) {
        bindSubscription(next.url);
      }

      if (prevUrl !== next.url || prevCustom !== nextCustom || prevMode !== nextMode) {
        autoRetryUsed = false;
        resolvedSrc = nextCustom.trim() || null;
        startResolve();
      } else {
        renderDom();
      }
    },
    destroy() {
      destroyed = true;
      clearPendingResolve();
      if (unsubFavicon) {
        unsubFavicon();
        unsubFavicon = null;
      }
    },
  };
}
