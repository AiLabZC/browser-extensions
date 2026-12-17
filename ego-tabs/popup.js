import { ARCHIVE_REASONS, IDLE_PRESETS, PROTECTION_LABELS } from './core/constants.js';
import { normalizeWhitelistPattern } from './core/url.js';

const params = new URLSearchParams(window.location.search);
const isFullMode = params.get('mode') === 'full';
if (isFullMode) {
  document.body.classList.add('mode-full');
}

const SELF_POPUP_BASE =
  typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('popup.html')
    : '';
const FAVICON_BASE =
  typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('/_favicon/')
    : '';

const PROGRESSIVE_BATCH = 80;

const state = {
  snapshot: null,
  activeNav: 'open', // 'open' | 'archive' | 'settings'
  openViewMode: 'focus', // 'focus' | 'domain'
  windowScope: 'current', // 'current' | 'all'
  archiveFilter: 'all', // 'all' | 'auto' | 'session' | 'starred'
  searchQuery: '',
  selectedIndex: -1,
  collapsedGroups: new Set(),
  editingSessionId: null,
  confirmClearArmed: false,
  actionableRows: [],
  openById: new Map(),
  archiveById: new Map(),
  dayBuckets: { startToday: 0, startYesterday: 0 },
  toastTimer: null,
  clearConfirmTimer: null,
  searchRaf: 0,
  progressiveObserver: null,
};

const dom = {
  openCountPill: document.getElementById('openCountPill'),
  pauseToggleBtn: document.getElementById('pauseToggleBtn'),
  pauseToggleText: document.getElementById('pauseToggleText'),
  pausePopover: document.getElementById('pausePopover'),
  resumePauseItem: document.getElementById('resumePauseItem'),
  jumpSettingsItem: document.getElementById('jumpSettingsItem'),
  stowOthersBtn: document.getElementById('stowOthersBtn'),
  openFullBtn: document.getElementById('openFullBtn'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  navTabs: Array.from(document.querySelectorAll('.nav-tab')),
  navOpenBadge: document.getElementById('navOpenBadge'),
  navArchiveBadge: document.getElementById('navArchiveBadge'),
  viewport: document.getElementById('viewport'),
  undoToast: document.getElementById('undoToast'),
  undoToastText: document.getElementById('undoToastText'),
  undoToastBtn: document.getElementById('undoToastBtn'),
  undoToastClose: document.getElementById('undoToastClose'),
};

if (isFullMode) {
  dom.openFullBtn.hidden = true;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'className') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      for (const [dk, dv] of Object.entries(value)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'hidden' || key === 'disabled' || key === 'checked') {
      node[key] = Boolean(value);
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

async function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function formatDuration(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 1) return '刚刚';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h${rem}m`;
}

function formatPresetLabel(minutes) {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = minutes / 60;
  return `${h} 小时`;
}

function formatClockTime(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getDateBucket(ts) {
  if (ts >= state.dayBuckets.startToday) return '今天';
  if (ts >= state.dayBuckets.startYesterday) return '昨天';
  return '更早';
}

function getFaviconUrl(pageUrl) {
  if (!pageUrl || !FAVICON_BASE) return '';
  if (
    pageUrl.startsWith('http://') ||
    pageUrl.startsWith('https://') ||
    pageUrl.startsWith('chrome-extension://')
  ) {
    return `${FAVICON_BASE}?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
  }
  return '';
}

function buildFaviconElement(pageUrl, domain, fallbackSrc = '') {
  const wrap = el('span', { className: 'favicon-wrap' });
  const src = getFaviconUrl(pageUrl) || fallbackSrc;
  const letter = (domain || pageUrl || '?').replace(/^www\./i, '').slice(0, 1) || '?';

  if (!src) {
    wrap.appendChild(el('span', { className: 'favicon-monogram', text: letter }));
    return wrap;
  }

  const img = el('img', {
    className: 'favicon-img',
    src,
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    dataset: { letter },
  });
  wrap.appendChild(img);
  return wrap;
}

function showToast(text, undoId = null) {
  if (!text) return;
  clearTimeout(state.toastTimer);
  dom.undoToastText.textContent = text;
  dom.undoToastBtn.hidden = !undoId;
  dom.undoToastBtn.dataset.undoId = undoId || '';
  dom.undoToast.hidden = false;
  state.toastTimer = setTimeout(() => {
    dom.undoToast.hidden = true;
  }, 8000);
}

function hideToast() {
  clearTimeout(state.toastTimer);
  dom.undoToast.hidden = true;
}

function isVisibleOpenItem(item) {
  if (!item) return false;
  if (SELF_POPUP_BASE && item.url && item.url.startsWith(SELF_POPUP_BASE)) {
    return false;
  }
  return true;
}

function applySnapshot(snap) {
  state.snapshot = snap;
  const n = new Date(snap.now);
  const startToday = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  state.dayBuckets = {
    startToday,
    startYesterday: startToday - 86_400_000,
  };

  state.openById.clear();
  for (let i = 0; i < snap.allItems.length; i += 1) {
    const item = snap.allItems[i];
    item._search = `${item.title}\0${item.url}\0${item.domain}`.toLowerCase();
    state.openById.set(item.id, item);
  }

  state.archiveById.clear();
  for (let i = 0; i < snap.archive.length; i += 1) {
    const entry = snap.archive[i];
    entry._search = `${entry.title}\0${entry.url}\0${entry.domain}\0${entry.sessionTitle || ''}`.toLowerCase();
    state.archiveById.set(entry.id, entry);
  }

  if (state.selectedIndex >= state.actionableRows.length) {
    state.selectedIndex = -1;
  }
}

function updateHeaderAndNav() {
  const snap = state.snapshot;
  if (!snap) return;

  const currentCount = snap.summary.currentWindowCount;
  dom.openCountPill.textContent = `${currentCount} 页`;
  dom.openCountPill.classList.toggle('is-high', currentCount >= snap.settings.badgeThreshold);

  dom.navOpenBadge.textContent = String(
    state.windowScope === 'all' ? snap.summary.totalCount : snap.summary.currentWindowCount
  );
  dom.navArchiveBadge.textContent = String(snap.archive.length);

  dom.stowOthersBtn.disabled = snap.summary.stowOtherTabIds.length === 0;

  dom.pauseToggleBtn.classList.remove('is-paused', 'is-disabled');
  if (!snap.settings.enabled) {
    dom.pauseToggleBtn.classList.add('is-disabled');
    dom.pauseToggleText.textContent = '已停用';
    dom.resumePauseItem.hidden = true;
  } else if (snap.isPaused && snap.settings.pausedUntil) {
    const minsLeft = Math.max(1, Math.ceil((snap.settings.pausedUntil - snap.now) / 60_000));
    dom.pauseToggleBtn.classList.add('is-paused');
    dom.pauseToggleText.textContent = `已暂停 ${formatDuration(minsLeft)}`;
    dom.resumePauseItem.hidden = false;
  } else {
    dom.pauseToggleText.textContent = '自动归档中';
    dom.resumePauseItem.hidden = true;
  }

  for (const btn of dom.navTabs) {
    const active = btn.dataset.nav === state.activeNav;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  dom.clearSearchBtn.hidden = !state.searchQuery;
}

function buildTimePill(item, settings, isPaused) {
  if (item.protectionReason) {
    const label = PROTECTION_LABELS[item.protectionReason] || '已保护';
    const cls =
      item.protectionReason === 'active'
        ? 'time-pill is-focus'
        : 'time-pill is-protected';
    return el('span', { className: cls, text: label });
  }

  if (item.idleMinutes < 1) {
    return el('span', { className: 'time-pill', text: '刚刚' });
  }

  const idleText = `${formatDuration(item.idleMinutes)}前`;
  const text =
    settings.enabled && !isPaused && item.minutesUntilArchive !== null
      ? `${idleText} · ${formatDuration(item.minutesUntilArchive)}后归档`
      : idleText;

  return el('span', {
    className: `time-pill${item.tier === 'stale' ? ' is-stale' : ''}`,
    text,
  });
}

function registerActionRow(rowEl, actionSpec) {
  const idx = state.actionableRows.length;
  rowEl.dataset.rowIndex = String(idx);
  if (idx === state.selectedIndex) {
    rowEl.dataset.selected = 'true';
  }
  state.actionableRows.push({ rowEl, ...actionSpec });
  return rowEl;
}

function renderOpenTabRow(item, { showWindowHint = false } = {}) {
  const snap = state.snapshot;
  const isWhitelisted = item.protectionReason === 'whitelist';

  const row = el('div', {
    className: `tab-row${item.active ? ' is-active-tab' : ''}`,
    role: 'button',
    tabindex: '0',
    dataset: { rowAction: 'focus-tab', id: item.id },
  });

  const actions = el('div', { className: 'row-actions' });
  if (!item.isSystem) {
    const pinBtn = el('button', {
      type: 'button',
      className: `row-btn${item.pinned ? ' is-on' : ''}`,
      title: item.pinned ? '取消固定标签' : '固定标签（不参与自动归档）',
      text: item.pinned ? '📌' : '📍',
      dataset: { btnAction: 'pin-tab', id: item.id },
    });

    const whitelistBtn = el('button', {
      type: 'button',
      className: `row-btn${isWhitelisted ? ' is-on' : ''}`,
      title: isWhitelisted ? `从白名单移除 ${item.domain}` : `永久保护 ${item.domain}`,
      text: '🛡',
      dataset: { btnAction: 'whitelist-domain', domain: item.domain },
    });
    if (!isWhitelisted) {
      whitelistBtn.style.opacity = '0.72';
    }

    const archiveBtn = el('button', {
      type: 'button',
      className: 'row-btn is-danger',
      title: '归档并关闭此标签 (Alt+Backspace)',
      text: '📥',
      dataset: { btnAction: 'archive-one', id: item.id },
    });

    actions.append(pinBtn, whitelistBtn, archiveBtn);
  }

  const meta = el(
    'div',
    { className: 'row-meta' },
    el('span', { className: 'row-domain', text: item.domain }),
    item.isDuplicate ? el('span', { className: 'mini-tag is-dup', text: '重复' }) : null,
    showWindowHint && !item.isCurrentWindow
      ? el('span', { className: 'mini-tag', text: '其他窗口' })
      : null
  );

  row.append(
    buildFaviconElement(item.url, item.domain, item.favIconUrl),
    el('div', { className: 'row-main' }, el('div', { className: 'row-title', text: item.title }), meta),
    el('div', { className: 'row-right' }, buildTimePill(item, snap.settings, snap.isPaused), actions)
  );

  return registerActionRow(row, {
    kind: 'open',
    item,
  });
}

function renderArchiveRow(entry, { showSessionTag = true } = {}) {
  const row = el('div', {
    className: 'tab-row',
    role: 'button',
    tabindex: '0',
    dataset: { rowAction: 'restore-item', id: entry.id },
  });

  const starBtn = el('button', {
    type: 'button',
    className: `row-btn${entry.starred ? ' is-on' : ''}`,
    title: entry.starred ? '取消星标' : '加星标（不受上限清理影响）',
    text: entry.starred ? '★' : '☆',
    dataset: { btnAction: 'star-archive', id: entry.id },
  });

  const deleteBtn = el('button', {
    type: 'button',
    className: 'row-btn is-danger',
    title: '彻底删除',
    text: '×',
    dataset: { btnAction: 'delete-archive', id: entry.id },
  });

  const meta = el(
    'div',
    { className: 'row-meta' },
    el('span', { className: 'row-domain', text: entry.domain }),
    el('span', { className: 'mini-tag', text: entry.reason || '已归档' }),
    showSessionTag && entry.sessionTitle
      ? el('span', { className: 'mini-tag', text: entry.sessionTitle })
      : null
  );

  row.append(
    buildFaviconElement(entry.url, entry.domain, entry.favIconUrl),
    el('div', { className: 'row-main' }, el('div', { className: 'row-title', text: entry.title }), meta),
    el(
      'div',
      { className: 'row-right' },
      el('span', { className: 'time-pill', text: formatClockTime(entry.archivedAt) }),
      el('div', { className: 'row-actions' }, starBtn, deleteBtn)
    )
  );

  return registerActionRow(row, {
    kind: 'archive',
    entry,
  });
}

function disconnectProgressiveObserver() {
  if (state.progressiveObserver) {
    state.progressiveObserver.disconnect();
    state.progressiveObserver = null;
  }
}

function attachProgressiveList(listEl, items, renderFn, startOffset) {
  let cursor = startOffset;
  if (cursor >= items.length) return;

  const remaining = () => items.length - cursor;
  const loadMoreBtn = el('button', {
    type: 'button',
    className: 'section-action',
    text: `显示更多 (剩余 ${remaining()} 条)`,
  });
  const sentinel = el(
    'div',
    { style: 'display:flex;justify-content:center;padding:8px 0;' },
    loadMoreBtn
  );

  const appendBatch = () => {
    const end = Math.min(items.length, cursor + PROGRESSIVE_BATCH);
    const frag = document.createDocumentFragment();
    for (let i = cursor; i < end; i += 1) {
      frag.appendChild(renderFn(items[i]));
    }
    cursor = end;
    listEl.insertBefore(frag, sentinel);
    if (cursor >= items.length) {
      sentinel.remove();
      disconnectProgressiveObserver();
    } else {
      loadMoreBtn.textContent = `显示更多 (剩余 ${remaining()} 条)`;
    }
  };

  loadMoreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    appendBatch();
  });

  listEl.appendChild(sentinel);

  if (typeof IntersectionObserver === 'function') {
    state.progressiveObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          appendBatch();
        }
      },
      { root: dom.viewport, rootMargin: '120px' }
    );
    state.progressiveObserver.observe(sentinel);
  }
}

function renderSearchView() {
  const snap = state.snapshot;
  const query = state.searchQuery.trim().toLowerCase();

  const matchingOpen = [];
  for (let i = 0; i < snap.allItems.length; i += 1) {
    const item = snap.allItems[i];
    if (!isVisibleOpenItem(item)) continue;
    if (item._search.includes(query)) matchingOpen.push(item);
  }

  const matchingArchive = [];
  for (let i = 0; i < snap.archive.length; i += 1) {
    const entry = snap.archive[i];
    if (entry._search.includes(query)) matchingArchive.push(entry);
  }

  if (matchingOpen.length === 0 && matchingArchive.length === 0) {
    dom.viewport.replaceChildren(
      el(
        'div',
        { className: 'empty-state' },
        el('div', { className: 'empty-title', text: '没有匹配的标签页' }),
        el('p', { className: 'empty-desc', text: '试试更换关键词，或按 Esc 清空搜索。' })
      )
    );
    return;
  }

  const fragment = document.createDocumentFragment();

  if (matchingOpen.length > 0) {
    const list = el('div', { className: 'row-list' });
    for (let i = 0; i < matchingOpen.length; i += 1) {
      list.appendChild(renderOpenTabRow(matchingOpen[i], { showWindowHint: true }));
    }
    fragment.appendChild(
      el(
        'section',
        { className: 'section-block' },
        el(
          'div',
          { className: 'section-header' },
          el(
            'div',
            { className: 'section-title-group' },
            el('h2', { className: 'section-title', text: '当前打开' }),
            el('span', { className: 'section-count', text: `${matchingOpen.length}` })
          )
        ),
        list
      )
    );
  }

  if (matchingArchive.length > 0) {
    const list = el('div', { className: 'row-list' });
    const initialEnd = Math.min(matchingArchive.length, PROGRESSIVE_BATCH);
    for (let i = 0; i < initialEnd; i += 1) {
      list.appendChild(renderArchiveRow(matchingArchive[i]));
    }
    if (initialEnd < matchingArchive.length) {
      attachProgressiveList(list, matchingArchive, (entry) => renderArchiveRow(entry), initialEnd);
    }
    fragment.appendChild(
      el(
        'section',
        { className: 'section-block' },
        el(
          'div',
          { className: 'section-header' },
          el(
            'div',
            { className: 'section-title-group' },
            el('h2', { className: 'section-title', text: '归档回收站' }),
            el('span', { className: 'section-count', text: `${matchingArchive.length}` })
          )
        ),
        list
      )
    );
  }

  dom.viewport.replaceChildren(fragment);
}

function renderOpenView() {
  const snap = state.snapshot;
  const fragment = document.createDocumentFragment();

  const dupIds = snap.summary.duplicateTabIds;
  const staleIds = snap.summary.staleTabIds;

  if (dupIds.length > 0 || staleIds.length > 0) {
    const parts = [];
    if (dupIds.length > 0) parts.push(`${dupIds.length} 个重复`);
    if (staleIds.length > 0) parts.push(`${staleIds.length} 个久未查看`);

    const reliefActions = el('div', { className: 'relief-actions' });
    if (dupIds.length > 0) {
      reliefActions.appendChild(
        el('button', {
          type: 'button',
          className: 'relief-btn',
          text: '一键去重',
          dataset: { btnAction: 'dedupe-tabs' },
        })
      );
    }
    if (staleIds.length > 0) {
      reliefActions.appendChild(
        el('button', {
          type: 'button',
          className: 'relief-btn',
          text: '归档久未看',
          dataset: { btnAction: 'archive-stale' },
        })
      );
    }

    fragment.appendChild(
      el(
        'div',
        { className: 'relief-bar' },
        el('span', { className: 'relief-summary', text: `减负建议：${parts.join(' · ')}` }),
        reliefActions
      )
    );
  }

  const viewSwitch = el(
    'div',
    { className: 'pill-switch' },
    el('button', {
      type: 'button',
      className: `pill-option${state.openViewMode === 'focus' ? ' is-active' : ''}`,
      text: '按专注度',
      dataset: { btnAction: 'set-view-mode', mode: 'focus' },
    }),
    el('button', {
      type: 'button',
      className: `pill-option${state.openViewMode === 'domain' ? ' is-active' : ''}`,
      text: '按网站分组',
      dataset: { btnAction: 'set-view-mode', mode: 'domain' },
    })
  );

  let scopeSwitch = null;
  if (snap.summary.otherWindowCount > 0 || state.windowScope === 'all') {
    scopeSwitch = el(
      'div',
      { className: 'pill-switch' },
      el('button', {
        type: 'button',
        className: `pill-option${state.windowScope === 'current' ? ' is-active' : ''}`,
        text: `当前窗口 (${snap.summary.currentWindowCount})`,
        dataset: { btnAction: 'set-window-scope', scope: 'current' },
      }),
      el('button', {
        type: 'button',
        className: `pill-option${state.windowScope === 'all' ? ' is-active' : ''}`,
        text: `全部窗口 (${snap.summary.totalCount})`,
        dataset: { btnAction: 'set-window-scope', scope: 'all' },
      })
    );
  }

  const clusterNowBtn = el('button', {
    type: 'button',
    className: 'btn-secondary btn-compact',
    text: '聚类标签栏',
    title: '按网站将当前标签栏中的同类网页聚在一起',
    dataset: { btnAction: 'cluster-tabs' },
  });

  const subToolbarRight = el('div', { className: 'topbar-actions' }, scopeSwitch, clusterNowBtn);
  fragment.appendChild(el('div', { className: 'sub-toolbar' }, viewSwitch, subToolbarRight));

  const visibleItems = snap.items.filter(isVisibleOpenItem);

  if (visibleItems.length === 0) {
    fragment.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('div', { className: 'empty-title', text: '标签栏很清爽' }),
        el('p', { className: 'empty-desc', text: '当前没有多余的打开标签需要处理。' })
      )
    );
    dom.viewport.replaceChildren(fragment);
    return;
  }

  if (state.openViewMode === 'domain') {
    const stack = el('div', { className: 'card-stack' });
    for (const group of snap.domainGroups) {
      const groupItems = group.tabs.filter(isVisibleOpenItem);
      if (groupItems.length === 0) continue;

      const list = el('div', { className: 'row-list' });
      for (const item of groupItems) {
        list.appendChild(renderOpenTabRow(item, { showWindowHint: state.windowScope === 'all' }));
      }

      const cardHeadActions = el('div', { className: 'group-card-actions' });
      if (group.whitelisted) {
        cardHeadActions.appendChild(el('span', { className: 'mini-tag', text: '白名单' }));
      }
      if (group.keepNewestArchiveIds.length >= 1 && groupItems.length >= 2) {
        cardHeadActions.appendChild(
          el('button', {
            type: 'button',
            className: 'section-action',
            text: '只留最近 1 个',
            dataset: { btnAction: 'collapse-domain', domain: group.domain },
          })
        );
      }

      const card = el(
        'section',
        { className: 'group-card' },
        el(
          'div',
          { className: 'group-card-head' },
          el(
            'div',
            { className: 'group-card-title-wrap' },
            buildFaviconElement(groupItems[0].url, group.domain, groupItems[0].favIconUrl),
            el('span', { className: 'group-card-title', text: group.domain }),
            el('span', { className: 'section-count', text: `${groupItems.length} 个` })
          ),
          cardHeadActions
        ),
        list
      );
      stack.appendChild(card);
    }
    fragment.appendChild(stack);
    dom.viewport.replaceChildren(fragment);
    return;
  }

  const tiers = [
    { key: 'focus', title: '正在专注', items: [] },
    { key: 'cooling', title: '稍早看过', items: [] },
    { key: 'stale', title: '久未查看', items: [] },
  ];
  const tierMap = new Map(tiers.map((t) => [t.key, t]));
  for (const item of visibleItems) {
    (tierMap.get(item.tier) || tierMap.get('cooling')).items.push(item);
  }

  for (const tier of tiers) {
    if (tier.items.length === 0) continue;

    let sectionActionBtn = null;
    if (tier.key === 'stale') {
      const archivableIds = tier.items
        .filter((item) => item.protectionReason === null)
        .map((item) => item.id);
      if (archivableIds.length > 0) {
        sectionActionBtn = el('button', {
          type: 'button',
          className: 'section-action',
          text: '全部归档',
          dataset: { btnAction: 'archive-stale-tier' },
        });
      }
    }

    const list = el('div', { className: 'row-list' });
    for (const item of tier.items) {
      list.appendChild(renderOpenTabRow(item, { showWindowHint: state.windowScope === 'all' }));
    }

    fragment.appendChild(
      el(
        'section',
        { className: 'section-block' },
        el(
          'div',
          { className: 'section-header' },
          el(
            'div',
            { className: 'section-title-group' },
            el('h2', { className: 'section-title', text: tier.title }),
            el('span', { className: 'section-count', text: `${tier.items.length}` })
          ),
          sectionActionBtn
        ),
        list
      )
    );
  }

  dom.viewport.replaceChildren(fragment);
}

function renderArchiveView() {
  const snap = state.snapshot;
  const fragment = document.createDocumentFragment();

  const filterBar = el(
    'div',
    { className: 'sub-toolbar' },
    el(
      'div',
      { className: 'pill-switch' },
      ...[
        { id: 'all', label: '全部' },
        { id: 'auto', label: '自动归档' },
        { id: 'session', label: '任务会话' },
        { id: 'starred', label: '已星标' },
      ].map((f) =>
        el('button', {
          type: 'button',
          className: `pill-option${state.archiveFilter === f.id ? ' is-active' : ''}`,
          text: f.label,
          dataset: { btnAction: 'set-archive-filter', filter: f.id },
        })
      )
    )
  );
  fragment.appendChild(filterBar);

  if (state.archiveFilter === 'session') {
    const itemsBySession = new Map();
    for (const entry of snap.archive) {
      if (!entry.sessionId) continue;
      if (!itemsBySession.has(entry.sessionId)) {
        itemsBySession.set(entry.sessionId, []);
      }
      itemsBySession.get(entry.sessionId).push(entry);
    }

    const sessions = snap.sessions.filter(
      (s) => (itemsBySession.get(s.id) || []).length > 0
    );

    if (sessions.length === 0) {
      fragment.appendChild(
        el(
          'div',
          { className: 'empty-state' },
          el('div', { className: 'empty-title', text: '还没有任务会话' }),
          el('p', {
            className: 'empty-desc',
            text: '点击右上角「收拢其余」或按 Alt+Shift+W，即可将当前任务标签打包暂存。',
          })
        )
      );
    } else {
      const stack = el('div', { className: 'card-stack' });
      for (const session of sessions) {
        const items = itemsBySession.get(session.id) || [];
        const isCollapsed = state.collapsedGroups.has(session.id);
        const isEditing = state.editingSessionId === session.id;

        let titleNode;
        if (isEditing) {
          const input = el('input', {
            type: 'text',
            className: 'session-rename-input',
            value: session.title,
            maxlength: '80',
          });
          const saveTitle = async () => {
            const nextTitle = input.value.trim();
            state.editingSessionId = null;
            if (nextTitle && nextTitle !== session.title) {
              await runMutation('RENAME_SESSION', { sessionId: session.id, title: nextTitle });
            } else {
              render();
            }
          };
          const form = el(
            'form',
            {
              className: 'session-rename-form',
              onSubmit: (e) => {
                e.preventDefault();
                saveTitle();
              },
            },
            input,
            el('button', { type: 'submit', className: 'section-action', text: '保存' }),
            el('button', {
              type: 'button',
              className: 'section-action',
              text: '取消',
              onClick: () => {
                state.editingSessionId = null;
                render();
              },
            })
          );
          titleNode = form;
          queueMicrotask(() => input.focus());
        } else {
          titleNode = el(
            'div',
            {
              className: 'group-card-title-wrap',
              style: 'cursor:pointer',
              dataset: { btnAction: 'toggle-session-collapse', sessionId: session.id },
            },
            el('span', { className: 'section-count', text: isCollapsed ? '▸' : '▾' }),
            el('span', { className: 'group-card-title', text: session.title }),
            el('span', {
              className: 'section-count',
              text: `${items.length} 个 · ${getDateBucket(session.createdAt)} ${formatClockTime(session.createdAt)}`,
            })
          );
        }

        const actions = isEditing
          ? null
          : el(
              'div',
              { className: 'group-card-actions' },
              el('button', {
                type: 'button',
                className: 'section-action',
                text: '整组恢复',
                dataset: { btnAction: 'restore-session', sessionId: session.id },
              }),
              el('button', {
                type: 'button',
                className: 'row-btn',
                title: '重命名会话',
                text: '✎',
                dataset: { btnAction: 'edit-session', sessionId: session.id },
              }),
              el('button', {
                type: 'button',
                className: 'row-btn is-danger',
                title: '删除整组',
                text: '×',
                dataset: { btnAction: 'delete-session', sessionId: session.id },
              })
            );

        const card = el(
          'section',
          { className: 'group-card' },
          el('div', { className: 'group-card-head' }, titleNode, actions)
        );

        if (!isCollapsed) {
          const list = el('div', { className: 'row-list' });
          for (const entry of items) {
            list.appendChild(renderArchiveRow(entry, { showSessionTag: false }));
          }
          card.appendChild(list);
        }

        stack.appendChild(card);
      }
      fragment.appendChild(stack);
    }
  } else {
    const filtered = snap.archive.filter((entry) => {
      if (state.archiveFilter === 'auto') return entry.reason === ARCHIVE_REASONS.auto;
      if (state.archiveFilter === 'starred') return Boolean(entry.starred);
      return true;
    });

    if (filtered.length === 0) {
      const emptyMsg =
        state.archiveFilter === 'starred'
          ? '还没有加星标的归档标签，点击列表中的 ☆ 可永久保留。'
          : '这里还没有已归档的标签页。';
      fragment.appendChild(
        el(
          'div',
          { className: 'empty-state' },
          el('div', { className: 'empty-title', text: '归档箱空空如也' }),
          el('p', { className: 'empty-desc', text: emptyMsg })
        )
      );
    } else {
      const buckets = [
        { name: '今天', items: [] },
        { name: '昨天', items: [] },
        { name: '更早', items: [] },
      ];
      const bucketMap = new Map(buckets.map((b) => [b.name, b]));
      for (const entry of filtered) {
        bucketMap.get(getDateBucket(entry.archivedAt)).items.push(entry);
      }

      let budget = PROGRESSIVE_BATCH;
      for (const bucket of buckets) {
        if (bucket.items.length === 0) continue;
        const list = el('div', { className: 'row-list' });
        const limit = Math.min(bucket.items.length, Math.max(20, budget));
        for (let i = 0; i < limit; i += 1) {
          list.appendChild(renderArchiveRow(bucket.items[i]));
        }
        budget = Math.max(0, budget - limit);
        if (limit < bucket.items.length) {
          attachProgressiveList(list, bucket.items, (entry) => renderArchiveRow(entry), limit);
        }
        fragment.appendChild(
          el(
            'section',
            { className: 'section-block' },
            el(
              'div',
              { className: 'section-header' },
              el(
                'div',
                { className: 'section-title-group' },
                el('h2', { className: 'section-title', text: bucket.name }),
                el('span', { className: 'section-count', text: `${bucket.items.length}` })
              )
            ),
            list
          )
        );
      }
    }
  }

  const clearableCount = snap.archive.filter((entry) => !entry.starred).length;
  const footer = el(
    'div',
    { className: 'archive-footer' },
    el('span', {
      text: `累计自动归档 ${snap.stats.totalAutoArchived} · 已恢复 ${snap.stats.totalRestored}`,
    }),
    clearableCount > 0
      ? el('button', {
          type: 'button',
          className: 'btn-danger-ghost',
          text: state.confirmClearArmed ? '再次点击确认清空' : `清空非星标 (${clearableCount})`,
          dataset: { btnAction: 'clear-archive' },
        })
      : null
  );
  fragment.appendChild(footer);

  dom.viewport.replaceChildren(fragment);
}

function makeSwitchRow(labelText, hintText, checked, onChange) {
  const toggleBtn = el('button', {
    type: 'button',
    className: 'switch',
    role: 'switch',
    'aria-checked': String(Boolean(checked)),
    onClick: () => onChange(!checked),
  });
  return el(
    'div',
    { className: 'setting-row' },
    el(
      'div',
      {},
      el('span', { className: 'setting-label', text: labelText }),
      hintText ? el('span', { className: 'setting-hint', text: hintText }) : null
    ),
    toggleBtn
  );
}

function renderSettingsView() {
  const snap = state.snapshot;
  const s = snap.settings;
  const stack = el('div', { className: 'settings-stack' });

  const pauseButtons = el(
    'div',
    { className: 'chip-row' },
    el('button', {
      type: 'button',
      className: 'chip',
      text: '暂停 1 小时',
      onClick: () => runPause(60),
    }),
    el('button', {
      type: 'button',
      className: 'chip',
      text: '暂停 3 小时',
      onClick: () => runPause(180),
    }),
    snap.isPaused
      ? el('button', {
          type: 'button',
          className: 'chip is-active',
          text: '立即恢复',
          onClick: () => runPause(0),
        })
      : null
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '自动归档开关' }),
      makeSwitchRow(
        '启用闲置自动归档',
        '按实际活跃轮询分钟计数，合盖休眠后不会突然批量误删',
        s.enabled,
        (val) => updateSetting({ enabled: val })
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', {
          className: 'setting-hint',
          text: snap.isPaused
            ? `暂停中，将于 ${formatClockTime(s.pausedUntil)} 自动恢复`
            : '临时需要保留所有页面时可随时暂停：',
        }),
        pauseButtons
      )
    )
  );

  const clusterModeRow = el(
    'div',
    { className: 'chip-row' },
    el('button', {
      type: 'button',
      className: `chip${s.clusterMode === 'group' ? ' is-active' : ''}`,
      text: '标签组聚类（推荐）',
      onClick: () => updateSetting({ clusterMode: 'group' }),
    }),
    el('button', {
      type: 'button',
      className: `chip${s.clusterMode === 'adjacent' ? ' is-active' : ''}`,
      text: '仅相邻排列',
      onClick: () => updateSetting({ clusterMode: 'adjacent' }),
    })
  );

  const clusterActionRow = el(
    'div',
    { className: 'chip-row' },
    el('button', {
      type: 'button',
      className: 'chip',
      text: '立即聚类当前窗口',
      dataset: { btnAction: 'cluster-tabs' },
    }),
    snap.autoGroupCount > 0
      ? el('button', {
          type: 'button',
          className: 'chip',
          text: `解散自动分组 (${snap.autoGroupCount})`,
          dataset: { btnAction: 'ungroup-auto-clusters' },
        })
      : null
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '同站标签聚类' }),
      makeSwitchRow(
        '自动按网站聚类标签页',
        '同网站 ≥ 2 个网页自动归到上方聚在一起，单个未聚类标签与新标签页自动排在最下方',
        s.autoCluster,
        (val) => updateSetting({ autoCluster: val })
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-label', text: '标签栏展现方式' }),
        clusterModeRow
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-hint', text: '也可随时手动整理或解散自动创建的分组：' }),
        clusterActionRow
      )
    )
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '新标签页去重' }),
      makeSwitchRow(
        '每个窗口仅保留一个新标签页',
        '打开新的 chrome://newtab/ 时自动关闭同窗口旧的空白新标签页，保留当前地址栏焦点',
        s.singleNewTab,
        (val) => updateSetting({ singleNewTab: val })
      )
    )
  );

  const customIdleInput = el('input', {
    type: 'number',
    className: 'num-input',
    min: '5',
    max: '4320',
    value: String(s.idleMinutes),
    'aria-label': '自定义闲置分钟数',
    onChange: (e) => {
      const val = Number(e.target.value);
      if (Number.isFinite(val) && val >= 5) {
        updateSetting({ idleMinutes: val });
      }
    },
  });

  const minOpenInput = el('input', {
    type: 'number',
    className: 'num-input',
    min: '1',
    max: '50',
    value: String(s.minOpenTabs),
    onChange: (e) => updateSetting({ minOpenTabs: Number(e.target.value) }),
  });

  const freshInput = el('input', {
    type: 'number',
    className: 'num-input',
    min: '3',
    max: '120',
    value: String(s.freshMinutes),
    onChange: (e) => updateSetting({ freshMinutes: Number(e.target.value) }),
  });

  const badgeInput = el('input', {
    type: 'number',
    className: 'num-input',
    min: '3',
    max: '99',
    value: String(s.badgeThreshold),
    onChange: (e) => updateSetting({ badgeThreshold: Number(e.target.value) }),
  });

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '闲置时间与保留下限' }),
      el(
        'div',
        { className: 'chip-row' },
        ...IDLE_PRESETS.map((preset) =>
          el('button', {
            type: 'button',
            className: `chip${s.idleMinutes === preset ? ' is-active' : ''}`,
            text: formatPresetLabel(preset),
            onClick: () => updateSetting({ idleMinutes: preset }),
          })
        )
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-label', text: '自定义闲置阈值（分钟）' }),
        customIdleInput
      ),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          {},
          el('span', { className: 'setting-label', text: '每窗口最少保留标签数' }),
          el('span', { className: 'setting-hint', text: '窗口打开总数不超过此数时不自动关闭' })
        ),
        minOpenInput
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-label', text: '「正在专注」时长窗口（分钟）' }),
        freshInput
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-label', text: '工具栏角标警示阈值' }),
        badgeInput
      )
    )
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '防误关保护' }),
      makeSwitchRow('保护固定标签页 (Pinned)', null, s.protectPinned, (val) =>
        updateSetting({ protectPinned: val })
      ),
      makeSwitchRow('保护播放音频/视频的标签页', null, s.protectAudible, (val) =>
        updateSetting({ protectAudible: val })
      ),
      makeSwitchRow('保护 Chrome 标签组内的网页', null, s.protectGrouped, (val) =>
        updateSetting({ protectGrouped: val })
      )
    )
  );

  const activeTab = snap.allItems.find(
    (item) => item.active && item.isCurrentWindow && !item.isSystem
  );
  const activeDomain = activeTab ? normalizeWhitelistPattern(activeTab.url) : '';
  const activeAlreadyWhitelisted = activeDomain && s.whitelist.includes(activeDomain);

  const wlInput = el('input', {
    type: 'text',
    className: 'text-input',
    placeholder: '输入域名，例如 github.com 或 docs.python.org',
  });

  const wlForm = el(
    'form',
    {
      className: 'inline-form',
      onSubmit: async (e) => {
        e.preventDefault();
        const pattern = normalizeWhitelistPattern(wlInput.value);
        if (!pattern) return;
        if (!s.whitelist.includes(pattern)) {
          await updateSetting({ whitelist: [...s.whitelist, pattern] });
        }
        wlInput.value = '';
      },
    },
    wlInput,
    el('button', { type: 'submit', className: 'btn-primary', text: '添加' })
  );

  const wlChips = el(
    'div',
    { className: 'chip-row' },
    ...s.whitelist.map((domain) =>
      el(
        'span',
        { className: 'whitelist-chip' },
        el('span', { text: domain }),
        el('button', {
          type: 'button',
          className: 'whitelist-remove',
          'aria-label': `移除 ${domain}`,
          text: '×',
          onClick: () =>
            updateSetting({ whitelist: s.whitelist.filter((d) => d !== domain) }),
        })
      )
    )
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '域名白名单（永不自动归档）' }),
      activeDomain
        ? el('button', {
            type: 'button',
            className: 'btn-secondary',
            disabled: activeAlreadyWhitelisted,
            text: activeAlreadyWhitelisted
              ? `当前网站已在白名单中：${activeDomain}`
              : `+ 保护当前网站：${activeDomain}`,
            onClick: () =>
              updateSetting({ whitelist: [...s.whitelist, activeDomain] }),
          })
        : null,
      wlForm,
      s.whitelist.length > 0
        ? wlChips
        : el('span', { className: 'setting-hint', text: '暂无白名单域名，支持主域匹配子域名。' })
    )
  );

  const maxItemsSelect = el(
    'select',
    {
      className: 'select-input',
      onChange: (e) => updateSetting({ maxArchiveItems: Number(e.target.value) }),
    },
    ...[200, 500, 1000].map((num) => {
      const opt = el('option', { value: String(num), text: `${num} 条` });
      if (s.maxArchiveItems === num) opt.selected = true;
      return opt;
    })
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '归档箱偏好' }),
      makeSwitchRow('恢复标签后从归档箱移除', null, s.removeFromArchiveOnRestore, (val) =>
        updateSetting({ removeFromArchiveOnRestore: val })
      ),
      makeSwitchRow('归档箱内自动去重同网址', null, s.dedupeArchive, (val) =>
        updateSetting({ dedupeArchive: val })
      ),
      el(
        'div',
        { className: 'setting-row' },
        el('span', { className: 'setting-label', text: '最大保留非星标条目数' }),
        maxItemsSelect
      )
    )
  );

  stack.appendChild(
    el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '快捷键' }),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          {},
          el('span', { className: 'setting-label', text: 'Alt+Shift+T · 打开快速选择面板' }),
          el('span', { className: 'setting-hint', text: 'Alt+Shift+W · 一键收拢当前窗口其余标签' })
        ),
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: '修改快捷键',
          onClick: () => send('OPEN_SHORTCUTS_PAGE'),
        })
      )
    )
  );

  dom.viewport.replaceChildren(stack);
}

function render() {
  if (!state.snapshot) return;
  disconnectProgressiveObserver();
  state.actionableRows = [];
  updateHeaderAndNav();

  if (state.searchQuery.trim()) {
    renderSearchView();
    return;
  }

  if (state.activeNav === 'open') {
    renderOpenView();
  } else if (state.activeNav === 'archive') {
    renderArchiveView();
  } else {
    renderSettingsView();
  }
}

async function loadSnapshot() {
  const res = await send('GET_SNAPSHOT', { scope: state.windowScope });
  if (!res?.ok) return;
  applySnapshot(res);
  render();
}

async function runMutation(type, payload = {}) {
  const res = await send(type, {
    ...payload,
    includeSnapshot: true,
    scope: state.windowScope,
  });
  if (res?.ok) {
    if (res.snapshot) {
      applySnapshot(res.snapshot);
      render();
    } else {
      await loadSnapshot();
    }
  }
  return res;
}

async function runPause(minutes) {
  const res = await runMutation('SET_PAUSE', { minutes });
  if (res?.ok) {
    showToast(minutes > 0 ? `自动归档已暂停 ${formatPresetLabel(minutes)}` : '已恢复自动归档');
  }
}

async function updateSetting(patch) {
  await runMutation('UPDATE_SETTINGS', { patch });
}

async function handleFocusTab(item) {
  const res = await send('FOCUS_TAB', {
    tabId: item.id,
    windowId: item.windowId,
    includeSnapshot: isFullMode,
    scope: state.windowScope,
  });
  if (!isFullMode) {
    window.close();
  } else if (res?.snapshot) {
    applySnapshot(res.snapshot);
    render();
  } else {
    await loadSnapshot();
  }
}

async function handleArchiveTabs(tabIds, reason, label) {
  const res = await runMutation('ARCHIVE_TABS', { tabIds, reason, label });
  if (res?.ok && res.archivedCount > 0) {
    showToast(label || `已归档 ${res.archivedCount} 个标签`, res.undoId);
  }
}

async function handleRestoreItems(ids) {
  const res = await send('RESTORE_ARCHIVE_ITEMS', {
    ids,
    includeSnapshot: isFullMode || ids.length !== 1,
    scope: state.windowScope,
  });
  if (res?.ok) {
    if (!isFullMode && ids.length === 1) {
      window.close();
    } else {
      showToast(`已恢复 ${res.restoredCount} 个标签`);
      if (res.snapshot) {
        applySnapshot(res.snapshot);
        render();
      } else {
        await loadSnapshot();
      }
    }
  }
}

async function handleRestoreSession(sessionId) {
  const res = await runMutation('RESTORE_SESSION', { sessionId });
  if (res?.ok) {
    showToast(`已恢复整组任务标签 (${res.restoredCount} 个)`);
  }
}

function syncRowSelection(nextIndex) {
  const total = state.actionableRows.length;
  if (total === 0) {
    state.selectedIndex = -1;
    return;
  }
  const clamped = ((nextIndex % total) + total) % total;
  if (state.selectedIndex >= 0 && state.actionableRows[state.selectedIndex]) {
    delete state.actionableRows[state.selectedIndex].rowEl.dataset.selected;
  }
  state.selectedIndex = clamped;
  const current = state.actionableRows[clamped];
  if (current) {
    current.rowEl.dataset.selected = 'true';
    current.rowEl.scrollIntoView({ block: 'nearest' });
  }
}

// Delegated broken-favicon replacement (zero per-img listeners)
dom.viewport.addEventListener(
  'error',
  (e) => {
    const target = e.target;
    if (target instanceof HTMLImageElement && target.classList.contains('favicon-img')) {
      const letter = target.dataset.letter || '?';
      const wrap = target.parentElement;
      if (wrap) {
        wrap.replaceChildren(el('span', { className: 'favicon-monogram', text: letter }));
      }
    }
  },
  true
);

// Single delegated click handler for viewport
dom.viewport.addEventListener('click', async (e) => {
  const btn = e.target instanceof Element ? e.target.closest('[data-btn-action]') : null;
  if (btn) {
    e.stopPropagation();
    const action = btn.dataset.btnAction;
    switch (action) {
      case 'pin-tab': {
        const tabId = Number(btn.dataset.id);
        await runMutation('TOGGLE_PIN_TAB', { tabId });
        return;
      }
      case 'whitelist-domain': {
        const domain = btn.dataset.domain;
        const res = await runMutation('TOGGLE_WHITELIST_DOMAIN', { domain });
        if (res?.ok) {
          showToast(
            res.whitelisted ? `已将 ${res.domain} 加入白名单` : `已将 ${res.domain} 移出白名单`
          );
        }
        return;
      }
      case 'archive-one': {
        const tabId = Number(btn.dataset.id);
        const item = state.openById.get(tabId);
        if (item) {
          await handleArchiveTabs([tabId], ARCHIVE_REASONS.manual, `已归档「${item.title}」`);
        }
        return;
      }
      case 'star-archive': {
        await runMutation('TOGGLE_STAR_ARCHIVE', { id: btn.dataset.id });
        return;
      }
      case 'delete-archive': {
        await runMutation('DELETE_ARCHIVE_ITEMS', { ids: [btn.dataset.id] });
        return;
      }
      case 'dedupe-tabs': {
        const res = await runMutation('DEDUPE_TABS', { scope: state.windowScope });
        if (res?.ok && res.archivedCount > 0) {
          showToast(`已去重归档 ${res.archivedCount} 个标签`, res.undoId);
        }
        return;
      }
      case 'cluster-tabs': {
        const res = await runMutation('CLUSTER_TABS', { scope: state.windowScope });
        if (res?.ok) {
          showToast(
            res.changed ? '已将同站标签页在标签栏中聚在一起' : '当前标签栏已按网站聚好',
            null
          );
        }
        return;
      }
      case 'ungroup-auto-clusters': {
        const res = await runMutation('UNGROUP_AUTO_CLUSTERS', { scope: state.windowScope });
        if (res?.ok) {
          showToast(
            res.ungroupedCount > 0
              ? `已解散自动聚类分组（${res.ungroupedCount} 个标签）`
              : '当前没有可解散的自动分组',
            null
          );
        }
        return;
      }
      case 'archive-stale': {
        const staleIds = state.snapshot?.summary.staleTabIds || [];
        if (staleIds.length > 0) {
          await handleArchiveTabs(
            staleIds,
            ARCHIVE_REASONS.manual,
            `已归档 ${staleIds.length} 个久未查看标签`
          );
        }
        return;
      }
      case 'archive-stale-tier': {
        const archivableIds = (state.snapshot?.items || [])
          .filter((item) => isVisibleOpenItem(item) && item.tier === 'stale' && item.protectionReason === null)
          .map((item) => item.id);
        if (archivableIds.length > 0) {
          await handleArchiveTabs(
            archivableIds,
            ARCHIVE_REASONS.manual,
            `已归档 ${archivableIds.length} 个久未查看标签`
          );
        }
        return;
      }
      case 'set-view-mode': {
        state.openViewMode = btn.dataset.mode;
        state.selectedIndex = -1;
        render();
        return;
      }
      case 'set-window-scope': {
        state.windowScope = btn.dataset.scope;
        state.selectedIndex = -1;
        await loadSnapshot();
        return;
      }
      case 'collapse-domain': {
        const domain = btn.dataset.domain;
        const res = await runMutation('COLLAPSE_DOMAIN', {
          domain,
          scope: state.windowScope,
        });
        if (res?.ok && res.archivedCount > 0) {
          showToast(`已收拢 ${domain} 的 ${res.archivedCount} 个标签`, res.undoId);
        }
        return;
      }
      case 'set-archive-filter': {
        state.archiveFilter = btn.dataset.filter;
        state.selectedIndex = -1;
        state.confirmClearArmed = false;
        render();
        return;
      }
      case 'toggle-session-collapse': {
        const sid = btn.dataset.sessionId;
        if (state.collapsedGroups.has(sid)) state.collapsedGroups.delete(sid);
        else state.collapsedGroups.add(sid);
        render();
        return;
      }
      case 'restore-session': {
        await handleRestoreSession(btn.dataset.sessionId);
        return;
      }
      case 'edit-session': {
        state.editingSessionId = btn.dataset.sessionId;
        render();
        return;
      }
      case 'delete-session': {
        await runMutation('DELETE_SESSION', { sessionId: btn.dataset.sessionId });
        return;
      }
      case 'clear-archive': {
        if (!state.confirmClearArmed) {
          state.confirmClearArmed = true;
          render();
          clearTimeout(state.clearConfirmTimer);
          state.clearConfirmTimer = setTimeout(() => {
            state.confirmClearArmed = false;
            if (state.activeNav === 'archive') render();
          }, 4000);
          return;
        }
        state.confirmClearArmed = false;
        clearTimeout(state.clearConfirmTimer);
        await runMutation('CLEAR_ARCHIVE', { includeStarred: false });
        return;
      }
      default:
        return;
    }
  }

  const row = e.target instanceof Element ? e.target.closest('[data-row-action]') : null;
  if (!row) return;
  const rowAction = row.dataset.rowAction;
  if (rowAction === 'focus-tab') {
    const item = state.openById.get(Number(row.dataset.id));
    if (item) await handleFocusTab(item);
  } else if (rowAction === 'restore-item') {
    await handleRestoreItems([row.dataset.id]);
  }
});

// Event Wiring
dom.searchInput.addEventListener('input', () => {
  state.searchQuery = dom.searchInput.value;
  state.selectedIndex = state.searchQuery.trim() ? 0 : -1;
  cancelAnimationFrame(state.searchRaf);
  state.searchRaf = requestAnimationFrame(() => render());
});

dom.clearSearchBtn.addEventListener('click', () => {
  cancelAnimationFrame(state.searchRaf);
  state.searchQuery = '';
  dom.searchInput.value = '';
  state.selectedIndex = -1;
  render();
  dom.searchInput.focus();
});

for (const btn of dom.navTabs) {
  btn.addEventListener('click', () => {
    state.activeNav = btn.dataset.nav;
    state.selectedIndex = -1;
    state.confirmClearArmed = false;
    state.editingSessionId = null;
    render();
  });
}

dom.pauseToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const willOpen = dom.pausePopover.hidden;
  dom.pausePopover.hidden = !willOpen;
  dom.pauseToggleBtn.setAttribute('aria-expanded', String(willOpen));
});

dom.pausePopover.addEventListener('click', async (e) => {
  const target = e.target.closest('button');
  if (!target) return;
  dom.pausePopover.hidden = true;
  dom.pauseToggleBtn.setAttribute('aria-expanded', 'false');

  if (target.id === 'jumpSettingsItem') {
    state.activeNav = 'settings';
    render();
    return;
  }
  const minutes = Number(target.dataset.pauseMinutes);
  if (Number.isFinite(minutes)) {
    await runPause(minutes);
  }
});

document.addEventListener('click', (e) => {
  if (!dom.pausePopover.hidden && !e.target.closest('.pause-menu-wrap')) {
    dom.pausePopover.hidden = true;
    dom.pauseToggleBtn.setAttribute('aria-expanded', 'false');
  }
});

dom.stowOthersBtn.addEventListener('click', async () => {
  const res = await runMutation('STOW_OTHER_TABS', {
    windowId: state.snapshot?.currentWindowId,
  });
  if (res?.ok && res.archivedCount > 0) {
    showToast(`已收拢 ${res.archivedCount} 个标签到「${res.sessionTitle}」`, res.undoId);
  }
});

dom.openFullBtn.addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?mode=full') });
  if (!isFullMode) window.close();
});

dom.undoToastBtn.addEventListener('click', async () => {
  const undoId = dom.undoToastBtn.dataset.undoId;
  hideToast();
  if (!undoId) return;
  await runMutation('UNDO_LAST_BATCH', { undoId });
});

dom.undoToastClose.addEventListener('click', hideToast);

document.addEventListener('keydown', async (e) => {
  const activeTag = document.activeElement?.tagName;
  const isEditingNonSearch =
    (activeTag === 'INPUT' || activeTag === 'SELECT') && document.activeElement !== dom.searchInput;

  if (e.key === 'Escape') {
    if (!dom.pausePopover.hidden) {
      dom.pausePopover.hidden = true;
      dom.pauseToggleBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    if (state.editingSessionId) {
      state.editingSessionId = null;
      render();
      return;
    }
    if (state.searchQuery) {
      e.preventDefault();
      state.searchQuery = '';
      dom.searchInput.value = '';
      state.selectedIndex = -1;
      render();
      return;
    }
    if (!isFullMode) {
      window.close();
    }
    return;
  }

  if (isEditingNonSearch) return;

  if (e.key === 'ArrowDown') {
    if (state.actionableRows.length > 0) {
      e.preventDefault();
      syncRowSelection(state.selectedIndex + 1);
    }
    return;
  }

  if (e.key === 'ArrowUp') {
    if (state.actionableRows.length > 0) {
      e.preventDefault();
      syncRowSelection(state.selectedIndex <= 0 ? state.actionableRows.length - 1 : state.selectedIndex - 1);
    }
    return;
  }

  if (e.key === 'Enter') {
    if (document.activeElement?.tagName === 'BUTTON') return;
    if (e.target instanceof Element && e.target.classList.contains('tab-row')) {
      e.preventDefault();
      e.target.click();
      return;
    }
    if (state.selectedIndex >= 0) {
      const selected = state.actionableRows[state.selectedIndex];
      if (!selected) return;
      e.preventDefault();
      if (selected.kind === 'open') {
        await handleFocusTab(selected.item);
      } else if (selected.kind === 'archive') {
        await handleRestoreItems([selected.entry.id]);
      }
    }
    return;
  }

  if ((e.altKey || e.ctrlKey) && e.key === 'Backspace' && state.selectedIndex >= 0) {
    const selected = state.actionableRows[state.selectedIndex];
    if (selected?.kind === 'open' && !selected.item.isSystem) {
      e.preventDefault();
      await handleArchiveTabs(
        [selected.item.id],
        ARCHIVE_REASONS.manual,
        `已归档「${selected.item.title}」`
      );
    }
  }
});

// Initial bootstrap
await loadSnapshot();
dom.searchInput.focus();
