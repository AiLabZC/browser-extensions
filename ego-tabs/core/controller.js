import {
  ALARM_NAME,
  ARCHIVE_REASONS,
  DEFAULT_STATS,
  STORAGE_KEYS,
} from './constants.js';
import {
  advanceIdleTick,
  analyzeOpenTabs,
  buildDefaultSessionTitle,
  createArchiveEntry,
  getTabUrl,
  isAutoArchivePaused,
  isNewTab,
  mergeIntoArchive,
  planSingletonsToBottom,
  planWindowClusters,
  reconcileActivity,
  sanitizeSettings,
  selectAutoArchiveCandidates,
  selectDuplicateNewTabIds,
} from './engine.js';
import { getClusterInfo, isSystemUrl, normalizeWhitelistPattern, parseTabUrl } from './url.js';

const BADGE_COLOR_NORMAL = '#31312e';
const BADGE_COLOR_WARN = '#ca3214';
const BADGE_COLOR_PAUSED = '#7c7b74';
const ALL_KEYS = Object.values(STORAGE_KEYS);
const LIGHT_KEYS = [STORAGE_KEYS.settings, STORAGE_KEYS.activity, STORAGE_KEYS.managedGroups];
const HEAVY_KEYS = [
  STORAGE_KEYS.archive,
  STORAGE_KEYS.sessions,
  STORAGE_KEYS.stats,
  STORAGE_KEYS.lastUndo,
];

export function createTabController(
  chromeApi,
  { now = () => Date.now(), randomId = () => crypto.randomUUID() } = {}
) {
  let queue = Promise.resolve();
  let lastBadgeText = null;
  let lastBadgeColor = null;
  let badgeTextColorSet = false;

  const cache = {
    hasLight: false,
    hasFull: false,
    hasStoredSettings: false,
    settings: sanitizeSettings(undefined),
    activity: {},
    managedGroups: {},
    archive: [],
    sessions: [],
    stats: { ...DEFAULT_STATS },
    lastUndo: null,
  };

  chromeApi.storage?.local?.onChanged?.addListener?.((changes) => {
    if (STORAGE_KEYS.settings in changes) {
      cache.hasStoredSettings = changes[STORAGE_KEYS.settings].newValue !== undefined;
      cache.settings = sanitizeSettings(changes[STORAGE_KEYS.settings].newValue);
    }
    if (STORAGE_KEYS.activity in changes) {
      const val = changes[STORAGE_KEYS.activity].newValue;
      cache.activity = val && typeof val === 'object' ? val : {};
    }
    if (STORAGE_KEYS.managedGroups in changes) {
      const val = changes[STORAGE_KEYS.managedGroups].newValue;
      cache.managedGroups = val && typeof val === 'object' ? val : {};
    }
    if (STORAGE_KEYS.archive in changes) {
      const val = changes[STORAGE_KEYS.archive].newValue;
      cache.archive = Array.isArray(val) ? val : [];
    }
    if (STORAGE_KEYS.sessions in changes) {
      const val = changes[STORAGE_KEYS.sessions].newValue;
      cache.sessions = Array.isArray(val) ? val : [];
    }
    if (STORAGE_KEYS.stats in changes) {
      cache.stats = { ...DEFAULT_STATS, ...(changes[STORAGE_KEYS.stats].newValue || {}) };
    }
    if (STORAGE_KEYS.lastUndo in changes) {
      cache.lastUndo = changes[STORAGE_KEYS.lastUndo].newValue || null;
    }
  });

  function enqueue(task) {
    const run = () => Promise.resolve().then(task);
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  function applyCachePatch(patch) {
    if (STORAGE_KEYS.settings in patch) {
      cache.hasStoredSettings = true;
      cache.settings = patch[STORAGE_KEYS.settings];
    }
    if (STORAGE_KEYS.activity in patch) {
      cache.activity = patch[STORAGE_KEYS.activity];
    }
    if (STORAGE_KEYS.managedGroups in patch) {
      cache.managedGroups = patch[STORAGE_KEYS.managedGroups];
    }
    if (STORAGE_KEYS.archive in patch) {
      cache.archive = patch[STORAGE_KEYS.archive];
    }
    if (STORAGE_KEYS.sessions in patch) {
      cache.sessions = patch[STORAGE_KEYS.sessions];
    }
    if (STORAGE_KEYS.stats in patch) {
      cache.stats = patch[STORAGE_KEYS.stats];
    }
    if (STORAGE_KEYS.lastUndo in patch) {
      cache.lastUndo = patch[STORAGE_KEYS.lastUndo];
    }
  }

  async function persistPatch(patch) {
    await chromeApi.storage.local.set(patch);
    applyCachePatch(patch);
  }

  async function loadLightState() {
    if (cache.hasLight) {
      return {
        hasStoredSettings: cache.hasStoredSettings,
        settings: cache.settings,
        activity: cache.activity,
        managedGroups: cache.managedGroups,
      };
    }
    const raw = await chromeApi.storage.local.get(LIGHT_KEYS);
    cache.hasStoredSettings = raw[STORAGE_KEYS.settings] !== undefined;
    cache.settings = sanitizeSettings(raw[STORAGE_KEYS.settings]);
    cache.activity =
      raw[STORAGE_KEYS.activity] && typeof raw[STORAGE_KEYS.activity] === 'object'
        ? raw[STORAGE_KEYS.activity]
        : {};
    cache.managedGroups =
      raw[STORAGE_KEYS.managedGroups] && typeof raw[STORAGE_KEYS.managedGroups] === 'object'
        ? raw[STORAGE_KEYS.managedGroups]
        : {};
    cache.hasLight = true;
    return {
      hasStoredSettings: cache.hasStoredSettings,
      settings: cache.settings,
      activity: cache.activity,
      managedGroups: cache.managedGroups,
    };
  }

  async function loadState() {
    if (cache.hasLight && cache.hasFull) {
      return {
        hasStoredSettings: cache.hasStoredSettings,
        settings: cache.settings,
        activity: cache.activity,
        managedGroups: cache.managedGroups,
        archive: cache.archive,
        sessions: cache.sessions,
        stats: cache.stats,
        lastUndo: cache.lastUndo,
      };
    }
    const keys = !cache.hasLight ? ALL_KEYS : HEAVY_KEYS;
    const raw = await chromeApi.storage.local.get(keys);
    if (!cache.hasLight) {
      cache.hasStoredSettings = raw[STORAGE_KEYS.settings] !== undefined;
      cache.settings = sanitizeSettings(raw[STORAGE_KEYS.settings]);
      cache.activity =
        raw[STORAGE_KEYS.activity] && typeof raw[STORAGE_KEYS.activity] === 'object'
          ? raw[STORAGE_KEYS.activity]
          : {};
      cache.managedGroups =
        raw[STORAGE_KEYS.managedGroups] && typeof raw[STORAGE_KEYS.managedGroups] === 'object'
          ? raw[STORAGE_KEYS.managedGroups]
          : {};
      cache.hasLight = true;
    }
    cache.archive = Array.isArray(raw[STORAGE_KEYS.archive]) ? raw[STORAGE_KEYS.archive] : [];
    cache.sessions = Array.isArray(raw[STORAGE_KEYS.sessions]) ? raw[STORAGE_KEYS.sessions] : [];
    cache.stats = { ...DEFAULT_STATS, ...(raw[STORAGE_KEYS.stats] || {}) };
    cache.lastUndo = raw[STORAGE_KEYS.lastUndo] || null;
    cache.hasFull = true;
    return {
      hasStoredSettings: cache.hasStoredSettings,
      settings: cache.settings,
      activity: cache.activity,
      managedGroups: cache.managedGroups,
      archive: cache.archive,
      sessions: cache.sessions,
      stats: cache.stats,
      lastUndo: cache.lastUndo,
    };
  }

  async function getCurrentWindowId(liveTabs = []) {
    try {
      const win = await chromeApi.windows.getLastFocused({ populate: false });
      if (win && typeof win.id === 'number' && win.id >= 0) {
        return win.id;
      }
    } catch {
      // Fall back to active tab's windowId below
    }
    const activeTab = liveTabs.find((tab) => tab?.active && typeof tab.windowId === 'number');
    if (activeTab) return activeTab.windowId;
    const anyTab = liveTabs.find((tab) => typeof tab?.windowId === 'number');
    return anyTab ? anyTab.windowId : null;
  }

  async function refreshBadge(liveTabs, currentWindowId, settings, ts = now()) {
    if (!chromeApi.action) return;

    let count = 0;
    for (let i = 0; i < liveTabs.length; i += 1) {
      const tab = liveTabs[i];
      if (
        currentWindowId !== null &&
        currentWindowId !== undefined &&
        tab.windowId !== currentWindowId
      ) {
        continue;
      }
      if (!isSystemUrl(getTabUrl(tab))) count += 1;
    }

    const pausedOrDisabled = !settings.enabled || isAutoArchivePaused(settings, ts);
    let text = '';
    if (pausedOrDisabled) {
      text = count > 0 ? `⏸${count > 99 ? '99' : count}` : '⏸';
    } else if (count > 0) {
      text = count > 99 ? '99+' : String(count);
    }

    const color = pausedOrDisabled
      ? BADGE_COLOR_PAUSED
      : count >= settings.badgeThreshold
        ? BADGE_COLOR_WARN
        : BADGE_COLOR_NORMAL;

    const ops = [];
    if (text !== lastBadgeText) {
      lastBadgeText = text;
      ops.push(chromeApi.action.setBadgeText({ text }));
    }
    if (color !== lastBadgeColor) {
      lastBadgeColor = color;
      ops.push(chromeApi.action.setBadgeBackgroundColor({ color }));
    }
    if (!badgeTextColorSet && chromeApi.action.setBadgeTextColor) {
      badgeTextColorSet = true;
      ops.push(chromeApi.action.setBadgeTextColor({ color: '#fdfdfc' }));
    }
    if (ops.length > 0) {
      await Promise.allSettled(ops);
    }
  }

  async function closeTabsSafely(tabIds) {
    if (!Array.isArray(tabIds) || tabIds.length === 0) return;
    try {
      await chromeApi.tabs.remove(tabIds);
    } catch {
      for (const tabId of tabIds) {
        try {
          await chromeApi.tabs.remove(tabId);
        } catch {
          // Tab already closed by user or browser
        }
      }
    }
  }

  function pruneEmptySessions(sessions, archive) {
    const remainingSessionIds = new Set();
    for (let i = 0; i < archive.length; i += 1) {
      if (archive[i]?.sessionId) remainingSessionIds.add(archive[i].sessionId);
    }
    return sessions.filter((session) => remainingSessionIds.has(session.id));
  }

  function buildSnapshotPayload(state, liveTabs, currentWindowId, scope, ts) {
    const analysis = analyzeOpenTabs(
      liveTabs,
      state.activity,
      state.settings,
      currentWindowId,
      ts,
      { scope, managedGroups: state.managedGroups }
    );
    const liveGroupIds = new Set();
    for (let i = 0; i < liveTabs.length; i += 1) {
      const tab = liveTabs[i];
      if (typeof tab?.groupId === 'number' && tab.groupId >= 0) {
        if (scope === 'all' || currentWindowId === null || tab.windowId === currentWindowId) {
          liveGroupIds.add(String(tab.groupId));
        }
      }
    }
    let autoGroupCount = 0;
    for (const gid of Object.keys(state.managedGroups || {})) {
      if (liveGroupIds.has(gid)) autoGroupCount += 1;
    }
    return {
      ok: true,
      now: ts,
      scope,
      currentWindowId,
      settings: state.settings,
      isPaused: isAutoArchivePaused(state.settings, ts),
      autoGroupCount,
      archive: state.archive,
      sessions: state.sessions,
      stats: state.stats,
      lastUndo: state.lastUndo,
      ...analysis,
    };
  }

  async function createTabsParallel(createSpecs) {
    let createdCount = 0;
    const CHUNK = 8;
    for (let i = 0; i < createSpecs.length; i += CHUNK) {
      const slice = createSpecs.slice(i, i + CHUNK);
      const results = await Promise.allSettled(
        slice.map((props) => chromeApi.tabs.create(props))
      );
      for (let j = 0; j < results.length; j += 1) {
        if (results[j].status === 'fulfilled') createdCount += 1;
      }
    }
    return createdCount;
  }

  async function archiveTabsTx(
    state,
    liveTabs,
    tabsToArchive,
    {
      reason = ARCHIVE_REASONS.manual,
      createSession = false,
      sessionTitle = null,
      recordUndo = false,
      undoLabel = '',
      nextActivityOverride = null,
      nextSettingsOverride = null,
      ts = now(),
    } = {}
  ) {
    const validTabs = (tabsToArchive || []).filter(
      (tab) => tab && typeof tab.id === 'number' && !isSystemUrl(getTabUrl(tab))
    );

    if (validTabs.length === 0) {
      if (nextActivityOverride || nextSettingsOverride) {
        const patch = {};
        if (nextActivityOverride) patch[STORAGE_KEYS.activity] = nextActivityOverride;
        if (nextSettingsOverride) patch[STORAGE_KEYS.settings] = nextSettingsOverride;
        await persistPatch(patch);
      }
      return { archivedCount: 0, sessionId: null, undoId: null, remainingTabs: liveTabs };
    }

    const settings = nextSettingsOverride || state.settings;
    const sessionId = createSession ? randomId() : null;
    const finalSessionTitle = createSession
      ? (sessionTitle || '').trim() || buildDefaultSessionTitle(validTabs, ts)
      : null;

    const newEntries = validTabs.map((tab) =>
      createArchiveEntry(tab, {
        id: randomId(),
        reason,
        now: ts,
        sessionId,
        sessionTitle: finalSessionTitle,
      })
    );

    const nextArchive = mergeIntoArchive(state.archive, newEntries, settings);
    const nextSessions = createSession
      ? [
          {
            id: sessionId,
            title: finalSessionTitle,
            createdAt: ts,
            count: newEntries.length,
          },
          ...state.sessions,
        ]
      : state.sessions;

    const nextStats = { ...state.stats };
    if (reason === ARCHIVE_REASONS.auto) {
      nextStats.totalAutoArchived = (nextStats.totalAutoArchived || 0) + validTabs.length;
    } else {
      nextStats.totalManualArchived = (nextStats.totalManualArchived || 0) + validTabs.length;
    }

    const closedIdSet = new Set(validTabs.map((tab) => tab.id));
    const baseActivity = nextActivityOverride || state.activity;
    const nextActivity = { ...baseActivity };
    for (const id of closedIdSet) {
      delete nextActivity[id];
      delete nextActivity[String(id)];
    }

    const undoId = recordUndo ? randomId() : null;
    const nextLastUndo = recordUndo
      ? {
          id: undoId,
          label: undoLabel || `已归档 ${validTabs.length} 个标签页`,
          createdAt: ts,
          reason,
          sessionId,
          createdEntryIds: newEntries.map((entry) => entry.id),
          tabs: validTabs.map((tab) => ({
            url: getTabUrl(tab),
            title: (tab.title || '').trim(),
            pinned: Boolean(tab.pinned),
            windowId: tab.windowId,
            index: tab.index,
          })),
        }
      : state.lastUndo;

    const payload = {
      [STORAGE_KEYS.archive]: nextArchive,
      [STORAGE_KEYS.sessions]: nextSessions,
      [STORAGE_KEYS.stats]: nextStats,
      [STORAGE_KEYS.activity]: nextActivity,
      [STORAGE_KEYS.lastUndo]: nextLastUndo,
    };
    if (nextSettingsOverride) {
      payload[STORAGE_KEYS.settings] = nextSettingsOverride;
    }

    // Safety invariant: always persist archive before closing browser tabs
    await persistPatch(payload);
    await closeTabsSafely(validTabs.map((tab) => tab.id));

    const remainingTabs = liveTabs.filter((tab) => !closedIdSet.has(tab.id));
    const currentWindowId = await getCurrentWindowId(remainingTabs);
    await refreshBadge(remainingTabs, currentWindowId, settings, ts);

    return {
      archivedCount: validTabs.length,
      sessionId,
      sessionTitle: finalSessionTitle,
      undoId,
      remainingTabs,
      currentWindowId,
    };
  }

  async function restoreItemsTx(state, itemsToRestore, { keepInArchive } = {}) {
    const items = (itemsToRestore || []).filter((item) => item && item.url && !isSystemUrl(item.url));
    if (items.length === 0) {
      return { restoredCount: 0 };
    }

    await createTabsParallel(
      items.map((item, idx) => ({
        url: item.url,
        active: idx === 0,
      }))
    );

    const shouldRemove =
      keepInArchive === undefined
        ? state.settings.removeFromArchiveOnRestore
        : !keepInArchive;

    const restoredIdSet = new Set(items.map((item) => item.id));
    const nextArchive = shouldRemove
      ? state.archive.filter((item) => !restoredIdSet.has(item.id))
      : state.archive;
    const nextSessions = shouldRemove
      ? pruneEmptySessions(state.sessions, nextArchive)
      : state.sessions;
    const nextStats = {
      ...state.stats,
      totalRestored: (state.stats.totalRestored || 0) + items.length,
    };

    await persistPatch({
      [STORAGE_KEYS.archive]: nextArchive,
      [STORAGE_KEYS.sessions]: nextSessions,
      [STORAGE_KEYS.stats]: nextStats,
    });

    const liveTabs = await chromeApi.tabs.query({});
    const currentWindowId = await getCurrentWindowId(liveTabs);
    await refreshBadge(liveTabs, currentWindowId, state.settings);

    return { restoredCount: items.length, liveTabs, currentWindowId };
  }

  async function ensureAlarm() {
    const existing = await chromeApi.alarms.get(ALARM_NAME);
    if (!existing) {
      await chromeApi.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
    }
  }

  async function closeDuplicateNewTabs(
    liveTabs,
    settings,
    activity,
    { windowId = null, preferredTabId = null } = {}
  ) {
    const duplicateIds = selectDuplicateNewTabIds(liveTabs, settings, {
      windowId,
      preferredTabId,
      activity,
    });
    if (duplicateIds.length === 0) {
      return { closedIds: [], remainingTabs: liveTabs };
    }
    await closeTabsSafely(duplicateIds);
    const closedSet = new Set(duplicateIds);
    const remainingTabs = liveTabs.filter((tab) => !closedSet.has(tab.id));
    return { closedIds: duplicateIds, remainingTabs };
  }

  async function ungroupTabsSafely(tabIds) {
    if (!Array.isArray(tabIds) || tabIds.length === 0 || !chromeApi.tabs?.ungroup) return 0;
    try {
      await chromeApi.tabs.ungroup(tabIds);
      return tabIds.length;
    } catch {
      let count = 0;
      for (const tabId of tabIds) {
        try {
          await chromeApi.tabs.ungroup(tabId);
          count += 1;
        } catch {
          // Tab closed, pinned, or being dragged
        }
      }
      return count;
    }
  }

  function managedGroupsEqual(a, b) {
    const keysA = Object.keys(a || {});
    const keysB = Object.keys(b || {});
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
      const k = keysA[i];
      if (!Object.hasOwn(b, k)) return false;
      const va = a[k];
      const vb = b[k];
      if (!va || !vb || va.key !== vb.key || va.label !== vb.label || va.color !== vb.color) {
        return false;
      }
    }
    return true;
  }

  async function syncManagedGroups(liveTabs, currentManaged = {}) {
    const nextManaged = {};
    const tabsByGroup = new Map();
    for (let i = 0; i < liveTabs.length; i += 1) {
      const tab = liveTabs[i];
      if (!tab || typeof tab.groupId !== 'number' || tab.groupId < 0) continue;
      let list = tabsByGroup.get(tab.groupId);
      if (!list) {
        list = [];
        tabsByGroup.set(tab.groupId, list);
      }
      list.push(tab);
    }

    let browserGroups = null;
    if (chromeApi.tabGroups?.query) {
      try {
        browserGroups = await chromeApi.tabGroups.query({});
      } catch {
        browserGroups = null;
      }
    }
    const groupMetaById = new Map();
    if (Array.isArray(browserGroups)) {
      for (let i = 0; i < browserGroups.length; i += 1) {
        const g = browserGroups[i];
        if (g && typeof g.id === 'number') {
          groupMetaById.set(g.id, g);
        }
      }
    }

    // Retain still-existing managed groups unless the user manually renamed them
    for (const [gidStr, rec] of Object.entries(currentManaged || {})) {
      const gid = Number(gidStr);
      if (!Number.isFinite(gid) || !tabsByGroup.has(gid) || !rec?.key) continue;
      const liveMeta = groupMetaById.get(gid);
      if (liveMeta && typeof liveMeta.title === 'string' && liveMeta.title !== rec.label) {
        continue;
      }
      nextManaged[gidStr] = {
        key: rec.key,
        label: rec.label,
        color: rec.color || liveMeta?.color || 'blue',
        windowId: liveMeta?.windowId ?? rec.windowId ?? tabsByGroup.get(gid)[0]?.windowId ?? 0,
      };
    }

    // Adopt browser-restored auto-groups whose title/color/tabs match a single site cluster
    if (Array.isArray(browserGroups)) {
      for (let i = 0; i < browserGroups.length; i += 1) {
        const g = browserGroups[i];
        if (!g || typeof g.id !== 'number') continue;
        const gidStr = String(g.id);
        if (Object.hasOwn(nextManaged, gidStr)) continue;
        const groupTabs = tabsByGroup.get(g.id);
        if (!groupTabs || groupTabs.length === 0) continue;

        let sharedInfo = null;
        let allMatch = true;
        for (let j = 0; j < groupTabs.length; j += 1) {
          const info = getClusterInfo(getTabUrl(groupTabs[j]));
          if (!info) {
            allMatch = false;
            break;
          }
          if (!sharedInfo) {
            sharedInfo = info;
          } else if (sharedInfo.key !== info.key) {
            allMatch = false;
            break;
          }
        }
        if (
          allMatch &&
          sharedInfo &&
          g.title === sharedInfo.label &&
          (!g.color || g.color === sharedInfo.color)
        ) {
          nextManaged[gidStr] = {
            key: sharedInfo.key,
            label: sharedInfo.label,
            color: sharedInfo.color,
            windowId: g.windowId,
          };
        }
      }
    }

    if (!managedGroupsEqual(currentManaged, nextManaged)) {
      await persistPatch({ [STORAGE_KEYS.managedGroups]: nextManaged });
    }
    return nextManaged;
  }

  async function clusterWindows(
    liveTabs,
    settings,
    currentManaged,
    { windowId = null, focusTabId = null, fullReorder = false, force = false } = {}
  ) {
    if (!force && !settings?.autoCluster) {
      return {
        changed: false,
        groupedClusters: 0,
        movedCount: 0,
        ungroupedCount: 0,
        managedGroups: currentManaged || {},
      };
    }

    const canUseTabGroups = Boolean(
      chromeApi.tabs?.group && chromeApi.tabs?.ungroup && chromeApi.tabGroups?.update
    );
    const mode = settings.clusterMode === 'adjacent' || !canUseTabGroups ? 'adjacent' : 'group';
    const nextManaged = { ...(await syncManagedGroups(liveTabs, currentManaged)) };

    const byWindow = new Map();
    for (let i = 0; i < liveTabs.length; i += 1) {
      const tab = liveTabs[i];
      if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') continue;
      if (windowId !== null && windowId !== undefined && tab.windowId !== windowId) continue;
      let list = byWindow.get(tab.windowId);
      if (!list) {
        list = [];
        byWindow.set(tab.windowId, list);
      }
      list.push(tab);
    }

    let groupedClusters = 0;
    let ungroupedCount = 0;
    let movedCount = 0;
    let changed = false;

    for (const [winId, winTabs] of byWindow.entries()) {
      const plan = planWindowClusters(winTabs, nextManaged, {
        mode,
        focusTabId,
        fullReorder,
      });

      let windowChanged = false;

      for (let i = 0; i < plan.groupOps.length; i += 1) {
        const op = plan.groupOps[i];
        try {
          if (op.action === 'createGroup') {
            const groupId = await chromeApi.tabs.group({
              tabIds: op.tabIds,
              createProperties: { windowId: winId },
            });
            if (typeof groupId === 'number' && groupId >= 0) {
              await chromeApi.tabGroups
                .update(groupId, { title: op.label, color: op.color })
                .catch(() => {});
              nextManaged[String(groupId)] = {
                key: op.key,
                label: op.label,
                color: op.color,
                windowId: winId,
              };
              groupedClusters += 1;
              windowChanged = true;
              changed = true;
            }
          } else if (op.action === 'addToGroup') {
            await chromeApi.tabs.group({
              groupId: op.groupId,
              tabIds: op.tabIds,
            });
            nextManaged[String(op.groupId)] = {
              key: op.key,
              label: op.label,
              color: op.color,
              windowId: winId,
            };
            groupedClusters += 1;
            windowChanged = true;
            changed = true;
          }
        } catch {
          // Ignore transient Chromium errors (e.g. user actively dragging a tab)
        }
      }

      if (plan.ungroupTabIds.length > 0) {
        const removed = await ungroupTabsSafely(plan.ungroupTabIds);
        if (removed > 0) {
          ungroupedCount += removed;
          windowChanged = true;
          changed = true;
        }
      }

      if (plan.moves.length > 0 && chromeApi.tabs?.move) {
        for (let i = 0; i < plan.moves.length; i += 1) {
          const mv = plan.moves[i];
          try {
            await chromeApi.tabs.move(mv.tabId, { index: mv.index });
            movedCount += 1;
            windowChanged = true;
            changed = true;
          } catch {
            // Ignore transient move errors during user drag
          }
        }
      }

      if (chromeApi.tabs?.move) {
        const latestWinTabs = windowChanged
          ? await chromeApi.tabs.query({ windowId: winId })
          : winTabs;
        const tailMoves = planSingletonsToBottom(latestWinTabs, {
          mode,
          managedGroups: nextManaged,
        });
        for (let i = 0; i < tailMoves.length; i += 1) {
          const mv = tailMoves[i];
          try {
            await chromeApi.tabs.move(mv.tabId, { index: mv.index });
            movedCount += 1;
            changed = true;
          } catch {
            // Ignore transient move errors during user drag
          }
        }
      }
    }

    if (changed) {
      const freshTabs = await chromeApi.tabs.query({});
      const prunedManaged = await syncManagedGroups(freshTabs, nextManaged);
      return {
        changed: true,
        groupedClusters,
        ungroupedCount,
        movedCount,
        managedGroups: prunedManaged,
        liveTabs: freshTabs,
      };
    }

    return {
      changed: false,
      groupedClusters: 0,
      ungroupedCount: 0,
      movedCount: 0,
      managedGroups: nextManaged,
      liveTabs,
    };
  }

  async function ungroupAutoClustersInternal(liveTabs, currentManaged, { windowId = null } = {}) {
    const synced = await syncManagedGroups(liveTabs, currentManaged);
    const targetTabIds = [];
    const removedGroupKeys = new Set();

    for (let i = 0; i < liveTabs.length; i += 1) {
      const tab = liveTabs[i];
      if (!tab || typeof tab.groupId !== 'number' || tab.groupId < 0) continue;
      if (windowId !== null && windowId !== undefined && tab.windowId !== windowId) continue;
      const gidStr = String(tab.groupId);
      if (Object.hasOwn(synced, gidStr)) {
        targetTabIds.push(tab.id);
        removedGroupKeys.add(gidStr);
      }
    }

    const ungroupedCount = await ungroupTabsSafely(targetTabIds);
    const nextManaged = { ...synced };
    for (const gidStr of removedGroupKeys) {
      delete nextManaged[gidStr];
    }
    if (!managedGroupsEqual(synced, nextManaged)) {
      await persistPatch({ [STORAGE_KEYS.managedGroups]: nextManaged });
    }
    const freshTabs = ungroupedCount > 0 ? await chromeApi.tabs.query({}) : liveTabs;
    return { ungroupedCount, managedGroups: nextManaged, liveTabs: freshTabs };
  }

  async function syncAndRefreshBadge({ windowId = null, preferredTabId = null } = {}) {
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const liveTabs = await chromeApi.tabs.query({});
      const { remainingTabs } = await closeDuplicateNewTabs(
        liveTabs,
        light.settings,
        light.activity,
        { windowId, preferredTabId }
      );
      const clusterRes = await clusterWindows(
        remainingTabs,
        light.settings,
        light.managedGroups,
        { windowId, fullReorder: true }
      );
      const finalTabs = clusterRes.liveTabs || remainingTabs;
      const nextActivity = reconcileActivity(light.activity, finalTabs, ts);

      const patch = { [STORAGE_KEYS.activity]: nextActivity };
      if (!light.hasStoredSettings) {
        patch[STORAGE_KEYS.settings] = light.settings;
      }
      await persistPatch(patch);

      const currentWindowId = await getCurrentWindowId(finalTabs);
      await refreshBadge(finalTabs, currentWindowId, light.settings, ts);
    });
  }

  async function handleInstalled() {
    await ensureAlarm();
    await syncAndRefreshBadge();
  }

  async function handleStartup() {
    await ensureAlarm();
    await syncAndRefreshBadge();
  }

  async function handleTabActivated(activeInfo) {
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const winId = typeof activeInfo?.windowId === 'number' ? activeInfo.windowId : null;
      const scopedTabs =
        winId !== null
          ? await chromeApi.tabs.query({ windowId: winId })
          : await chromeApi.tabs.query({});

      const nextActivity = { ...light.activity };
      const tabId = activeInfo?.tabId;
      if (typeof tabId === 'number') {
        const key = String(tabId);
        const tabObj = scopedTabs.find((t) => t.id === tabId);
        const existing = nextActivity[key] || nextActivity[tabId];
        const navKey = tabObj ? parseTabUrl(getTabUrl(tabObj)).navKey : existing?.navKey || '';
        nextActivity[key] = {
          firstSeenAt: typeof existing?.firstSeenAt === 'number' ? existing.firstSeenAt : ts,
          lastActiveAt: ts,
          idleMinutes: 0,
          navKey: navKey || existing?.navKey || '',
        };
      }
      await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
      const currentWindowId = winId ?? (await getCurrentWindowId(scopedTabs));
      await refreshBadge(scopedTabs, currentWindowId, light.settings, ts);
    });
  }

  async function handleTabCreated(tab) {
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const winId = typeof tab?.windowId === 'number' ? tab.windowId : null;
      const preferredTabId = typeof tab?.id === 'number' ? tab.id : null;

      if (light.settings.singleNewTab && isNewTab(tab) && winId !== null) {
        const winTabs = await chromeApi.tabs.query({ windowId: winId });
        await closeDuplicateNewTabs(winTabs, light.settings, light.activity, {
          windowId: winId,
          preferredTabId,
        });
      }

      if (light.settings.autoCluster && winId !== null && tab) {
        const winTabs = await chromeApi.tabs.query({ windowId: winId });
        await clusterWindows(winTabs, light.settings, light.managedGroups, {
          windowId: winId,
          focusTabId: preferredTabId,
          fullReorder: false,
        });
      }

      const liveTabs = await chromeApi.tabs.query({});
      const nextActivity = reconcileActivity(light.activity, liveTabs, ts);
      const patch = { [STORAGE_KEYS.activity]: nextActivity };
      if (!light.hasStoredSettings) {
        patch[STORAGE_KEYS.settings] = light.settings;
      }
      await persistPatch(patch);

      const currentWindowId = winId ?? (await getCurrentWindowId(liveTabs));
      await refreshBadge(liveTabs, currentWindowId, light.settings, ts);
    });
  }

  async function handleTabUpdated(tabId, changeInfo, tab) {
    if (
      !changeInfo ||
      (!changeInfo.url &&
        changeInfo.status !== 'complete' &&
        changeInfo.pinned === undefined &&
        changeInfo.audible === undefined &&
        changeInfo.groupId === undefined)
    ) {
      return;
    }

    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const winId = typeof tab?.windowId === 'number' ? tab.windowId : null;
      let activityBase = light.activity;
      let scopedTabs = null;
      let closedTabSet = null;

      if (light.settings.singleNewTab && tab && isNewTab(tab)) {
        scopedTabs =
          winId !== null
            ? await chromeApi.tabs.query({ windowId: winId })
            : await chromeApi.tabs.query({});
        const dedupeRes = await closeDuplicateNewTabs(scopedTabs, light.settings, activityBase, {
          windowId: winId,
          preferredTabId: typeof tabId === 'number' ? tabId : null,
        });
        scopedTabs = dedupeRes.remainingTabs;
        if (dedupeRes.closedIds.length > 0) {
          closedTabSet = new Set(dedupeRes.closedIds);
          const cleaned = { ...activityBase };
          for (const closedId of dedupeRes.closedIds) {
            delete cleaned[closedId];
            delete cleaned[String(closedId)];
          }
          activityBase = cleaned;
          await persistPatch({ [STORAGE_KEYS.activity]: activityBase });
        }
      }

      const shouldRecluster =
        light.settings.autoCluster &&
        tab &&
        winId !== null &&
        !closedTabSet?.has(tabId) &&
        (changeInfo.url !== undefined ||
          changeInfo.status === 'complete' ||
          changeInfo.pinned === false);

      if (shouldRecluster) {
        const winTabs = scopedTabs ?? (await chromeApi.tabs.query({ windowId: winId }));
        const clusterRes = await clusterWindows(winTabs, light.settings, cache.managedGroups, {
          windowId: winId,
          focusTabId: typeof tabId === 'number' ? tabId : null,
          fullReorder: false,
        });
        if (clusterRes.changed) {
          scopedTabs = await chromeApi.tabs.query({ windowId: winId });
        }
      }

      if (typeof tabId === 'number' && tab && !closedTabSet?.has(tabId)) {
        const key = String(tabId);
        const existing = activityBase[key] || activityBase[tabId];
        const navKey = parseTabUrl(getTabUrl(tab)).navKey;
        const needsUpdate =
          !existing ||
          (navKey && existing.navKey !== navKey) ||
          (tab.active && existing.idleMinutes !== 0);

        if (needsUpdate) {
          const nextActivity = {
            ...activityBase,
            [key]: {
              firstSeenAt: typeof existing?.firstSeenAt === 'number' ? existing.firstSeenAt : ts,
              lastActiveAt: tab.active ? ts : existing?.lastActiveAt ?? ts,
              idleMinutes: tab.active ? 0 : existing?.idleMinutes ?? 0,
              navKey: navKey || existing?.navKey || '',
            },
          };
          await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
        }
      }

      if (changeInfo.url !== undefined || changeInfo.status === 'complete' || closedTabSet) {
        const tabsForBadge =
          scopedTabs ??
          (winId !== null
            ? await chromeApi.tabs.query({ windowId: winId })
            : await chromeApi.tabs.query({}));
        const currentWindowId = winId ?? (await getCurrentWindowId(tabsForBadge));
        await refreshBadge(tabsForBadge, currentWindowId, light.settings, ts);
      }
    });
  }

  async function handleTabAttached(tabId, attachInfo) {
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      if (!light.settings.singleNewTab && !light.settings.autoCluster) return;
      const winId = typeof attachInfo?.newWindowId === 'number' ? attachInfo.newWindowId : null;
      let scopedTabs =
        winId !== null
          ? await chromeApi.tabs.query({ windowId: winId })
          : await chromeApi.tabs.query({});
      if (light.settings.singleNewTab) {
        const { closedIds, remainingTabs } = await closeDuplicateNewTabs(
          scopedTabs,
          light.settings,
          light.activity,
          { windowId: winId, preferredTabId: typeof tabId === 'number' ? tabId : null }
        );
        scopedTabs = remainingTabs;
        if (closedIds.length > 0) {
          const nextActivity = { ...light.activity };
          for (const closedId of closedIds) {
            delete nextActivity[closedId];
            delete nextActivity[String(closedId)];
          }
          await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
        }
      }
      if (light.settings.autoCluster && winId !== null) {
        await clusterWindows(scopedTabs, light.settings, cache.managedGroups, {
          windowId: winId,
          focusTabId: typeof tabId === 'number' ? tabId : null,
          fullReorder: false,
        });
      }
      const currentWindowId = winId ?? (await getCurrentWindowId(scopedTabs));
      await refreshBadge(scopedTabs, currentWindowId, light.settings, ts);
    });
  }

  async function handleTabRemoved(tabId, removeInfo) {
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const strId = String(tabId);
      if (Object.hasOwn(light.activity, tabId) || Object.hasOwn(light.activity, strId)) {
        const nextActivity = { ...light.activity };
        delete nextActivity[tabId];
        delete nextActivity[strId];
        await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
      }
      let liveTabs = await chromeApi.tabs.query({});
      if (light.settings.autoCluster && !removeInfo?.isWindowClosing) {
        const winId = typeof removeInfo?.windowId === 'number' ? removeInfo.windowId : null;
        const clusterRes = await clusterWindows(liveTabs, light.settings, light.managedGroups, {
          windowId: winId,
          fullReorder: false,
        });
        liveTabs = clusterRes.liveTabs || liveTabs;
      }
      const currentWindowId = await getCurrentWindowId(liveTabs);
      await refreshBadge(liveTabs, currentWindowId, light.settings, ts);
    });
  }

  async function handleTabGroupUpdated(group) {
    if (!group || typeof group.id !== 'number') return;
    return enqueue(async () => {
      const light = await loadLightState();
      const gidStr = String(group.id);
      const rec = light.managedGroups?.[gidStr];
      if (!rec) return;
      if (typeof group.title === 'string' && group.title !== rec.label) {
        const nextManaged = { ...light.managedGroups };
        delete nextManaged[gidStr];
        await persistPatch({ [STORAGE_KEYS.managedGroups]: nextManaged });
      }
    });
  }

  async function handleTabGroupRemoved(group) {
    if (!group || typeof group.id !== 'number') return;
    return enqueue(async () => {
      const light = await loadLightState();
      const gidStr = String(group.id);
      if (!Object.hasOwn(light.managedGroups || {}, gidStr)) return;
      const nextManaged = { ...light.managedGroups };
      delete nextManaged[gidStr];
      await persistPatch({ [STORAGE_KEYS.managedGroups]: nextManaged });
    });
  }

  async function handleWindowFocusChanged(windowId) {
    if (typeof windowId !== 'number' || windowId < 0) return;
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const winTabs = await chromeApi.tabs.query({ windowId });
      const focusedActive = winTabs.find((tab) => tab.windowId === windowId && tab.active);
      if (focusedActive) {
        const key = String(focusedActive.id);
        const existing = light.activity[key] || light.activity[focusedActive.id];
        const nextActivity = {
          ...light.activity,
          [key]: {
            firstSeenAt: typeof existing?.firstSeenAt === 'number' ? existing.firstSeenAt : ts,
            lastActiveAt: ts,
            idleMinutes: 0,
            navKey: parseTabUrl(getTabUrl(focusedActive)).navKey || existing?.navKey || '',
          },
        };
        await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
      }
      await refreshBadge(winTabs, windowId, light.settings, ts);
    });
  }

  async function handleAlarm(alarm) {
    if (!alarm || alarm.name !== ALARM_NAME) return;
    return enqueue(async () => {
      const ts = now();
      const light = await loadLightState();
      const liveTabs = await chromeApi.tabs.query({});

      let effectiveSettings = light.settings;
      let settingsChanged = false;
      if (effectiveSettings.pausedUntil && effectiveSettings.pausedUntil <= ts) {
        effectiveSettings = { ...effectiveSettings, pausedUntil: null };
        settingsChanged = true;
      }

      const nextActivity = advanceIdleTick(light.activity, liveTabs, effectiveSettings, ts);
      const candidates = selectAutoArchiveCandidates(
        liveTabs,
        nextActivity,
        effectiveSettings,
        ts,
        { managedGroups: light.managedGroups }
      );

      if (candidates.length > 0) {
        const fullState = await loadState();
        return archiveTabsTx(fullState, liveTabs, candidates, {
          reason: ARCHIVE_REASONS.auto,
          recordUndo: false,
          nextActivityOverride: nextActivity,
          nextSettingsOverride: settingsChanged ? effectiveSettings : null,
          ts,
        });
      }

      const patch = { [STORAGE_KEYS.activity]: nextActivity };
      if (settingsChanged) {
        patch[STORAGE_KEYS.settings] = effectiveSettings;
      }
      await persistPatch(patch);
      const currentWindowId = await getCurrentWindowId(liveTabs);
      await refreshBadge(liveTabs, currentWindowId, effectiveSettings, ts);
      return { archivedCount: 0 };
    });
  }

  async function stowOtherTabsInternal(windowId, sessionTitle, { includeSnapshot = false, scope = 'current' } = {}) {
    return enqueue(async () => {
      const ts = now();
      const state = await loadState();
      const liveTabs = await chromeApi.tabs.query({});
      const targetWindowId =
        typeof windowId === 'number' && windowId >= 0
          ? windowId
          : await getCurrentWindowId(liveTabs);

      const analysis = analyzeOpenTabs(
        liveTabs,
        state.activity,
        state.settings,
        targetWindowId,
        ts,
        { scope: 'current', managedGroups: state.managedGroups }
      );

      const targetIds = new Set(analysis.summary.stowOtherTabIds);
      const tabsToStow = liveTabs.filter((tab) => targetIds.has(tab.id));
      if (tabsToStow.length === 0) {
        return { ok: true, archivedCount: 0 };
      }

      const result = await archiveTabsTx(state, liveTabs, tabsToStow, {
        reason: ARCHIVE_REASONS.session,
        createSession: true,
        sessionTitle,
        recordUndo: true,
        undoLabel: `已收拢 ${tabsToStow.length} 个标签到任务会话`,
        ts,
      });

      const response = {
        ok: true,
        archivedCount: result.archivedCount,
        sessionId: result.sessionId,
        sessionTitle: result.sessionTitle,
        undoId: result.undoId,
      };
      if (includeSnapshot) {
        response.snapshot = buildSnapshotPayload(
          cache,
          result.remainingTabs,
          result.currentWindowId,
          scope,
          ts
        );
      }
      return response;
    });
  }

  async function handleCommand(command) {
    if (command === 'stow-other-tabs') {
      return stowOtherTabsInternal();
    }
    return { ok: false };
  }

  async function attachSnapshotIfRequested(res, message, ts = now()) {
    if (!message.includeSnapshot) return res;
    const scope = message.scope === 'all' ? 'all' : 'current';
    const liveTabs = await chromeApi.tabs.query({});
    const currentWindowId = await getCurrentWindowId(liveTabs);
    const snapshot = buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, ts);
    return { ...res, snapshot };
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object') {
      return { ok: false, error: '无效消息。' };
    }

    switch (message.type) {
      case 'GET_SNAPSHOT': {
        return enqueue(async () => {
          const ts = now();
          const scope = message.scope === 'all' ? 'all' : 'current';
          const state = await loadState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);

          let effectiveSettings = state.settings;
          let settingsDirty = !state.hasStoredSettings;
          if (effectiveSettings.pausedUntil && effectiveSettings.pausedUntil <= ts) {
            effectiveSettings = { ...effectiveSettings, pausedUntil: null };
            settingsDirty = true;
          }

          const nextActivity = reconcileActivity(state.activity, liveTabs, ts);
          await syncManagedGroups(liveTabs, state.managedGroups);
          const patch = { [STORAGE_KEYS.activity]: nextActivity };
          if (settingsDirty) {
            patch[STORAGE_KEYS.settings] = effectiveSettings;
          }
          await persistPatch(patch);

          await refreshBadge(liveTabs, currentWindowId, effectiveSettings, ts);
          return buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, ts);
        });
      }

      case 'FOCUS_TAB': {
        return enqueue(async () => {
          const ts = now();
          const { tabId, windowId } = message;
          if (typeof tabId !== 'number') {
            return { ok: false, error: '无效的标签页 ID。' };
          }
          if (typeof windowId === 'number' && windowId >= 0) {
            await chromeApi.windows.update(windowId, { focused: true }).catch(() => {});
          }
          await chromeApi.tabs.update(tabId, { active: true });
          const light = await loadLightState();
          const liveTabs = await chromeApi.tabs.query({});
          const nextActivity = reconcileActivity(light.activity, liveTabs, ts);
          const key = String(tabId);
          nextActivity[key] = {
            ...(nextActivity[key] || { firstSeenAt: ts, navKey: '' }),
            lastActiveAt: ts,
            idleMinutes: 0,
          };
          await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
          const currentWindowId = await getCurrentWindowId(liveTabs);
          await refreshBadge(liveTabs, currentWindowId, light.settings, ts);
          return attachSnapshotIfRequested({ ok: true }, message, ts);
        });
      }

      case 'ARCHIVE_TABS': {
        return enqueue(async () => {
          const ts = now();
          const state = await loadState();
          const liveTabs = await chromeApi.tabs.query({});
          const idSet = new Set(Array.isArray(message.tabIds) ? message.tabIds : []);
          const targets = liveTabs.filter((tab) => idSet.has(tab.id));
          const reason = message.reason || ARCHIVE_REASONS.manual;
          const result = await archiveTabsTx(state, liveTabs, targets, {
            reason,
            recordUndo: true,
            undoLabel: message.label || `已归档 ${targets.length} 个标签页`,
            ts,
          });
          const res = {
            ok: true,
            archivedCount: result.archivedCount,
            sessionId: result.sessionId,
            sessionTitle: result.sessionTitle,
            undoId: result.undoId,
          };
          if (message.includeSnapshot) {
            const scope = message.scope === 'all' ? 'all' : 'current';
            const currentWindowId =
              result.currentWindowId ?? (await getCurrentWindowId(result.remainingTabs));
            res.snapshot = buildSnapshotPayload(
              cache,
              result.remainingTabs,
              currentWindowId,
              scope,
              ts
            );
          }
          return res;
        });
      }

      case 'DEDUPE_TABS': {
        return enqueue(async () => {
          const ts = now();
          const scope = message.scope === 'all' ? 'all' : 'current';
          const state = await loadState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          const analysis = analyzeOpenTabs(
            liveTabs,
            state.activity,
            state.settings,
            currentWindowId,
            ts,
            { scope, managedGroups: state.managedGroups }
          );
          const dupIdSet = new Set(analysis.summary.duplicateTabIds);
          const targets = liveTabs.filter((tab) => dupIdSet.has(tab.id));
          const result = await archiveTabsTx(state, liveTabs, targets, {
            reason: ARCHIVE_REASONS.duplicate,
            recordUndo: true,
            undoLabel: `已去重归档 ${targets.length} 个重复标签`,
            ts,
          });
          const res = {
            ok: true,
            archivedCount: result.archivedCount,
            sessionId: result.sessionId,
            sessionTitle: result.sessionTitle,
            undoId: result.undoId,
          };
          if (message.includeSnapshot) {
            res.snapshot = buildSnapshotPayload(
              cache,
              result.remainingTabs,
              result.currentWindowId ?? currentWindowId,
              scope,
              ts
            );
          }
          return res;
        });
      }

      case 'STOW_OTHER_TABS': {
        return stowOtherTabsInternal(message.windowId, message.sessionTitle, {
          includeSnapshot: Boolean(message.includeSnapshot),
          scope: message.scope === 'all' ? 'all' : 'current',
        });
      }

      case 'COLLAPSE_DOMAIN': {
        return enqueue(async () => {
          const ts = now();
          const scope = message.scope === 'all' ? 'all' : 'current';
          const domain = typeof message.domain === 'string' ? message.domain.trim() : '';
          if (!domain) return { ok: false, error: '未指定域名。' };

          const state = await loadState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          const analysis = analyzeOpenTabs(
            liveTabs,
            state.activity,
            state.settings,
            currentWindowId,
            ts,
            { scope, managedGroups: state.managedGroups }
          );
          const group = analysis.domainGroups.find((g) => g.domain === domain);
          if (!group || group.keepNewestArchiveIds.length === 0) {
            return { ok: true, archivedCount: 0 };
          }
          const targetIdSet = new Set(group.keepNewestArchiveIds);
          const targets = liveTabs.filter((tab) => targetIdSet.has(tab.id));
          const result = await archiveTabsTx(state, liveTabs, targets, {
            reason: ARCHIVE_REASONS.manual,
            recordUndo: true,
            undoLabel: `已收拢 ${domain} 的 ${targets.length} 个标签`,
            ts,
          });
          const res = {
            ok: true,
            archivedCount: result.archivedCount,
            sessionId: result.sessionId,
            sessionTitle: result.sessionTitle,
            undoId: result.undoId,
          };
          if (message.includeSnapshot) {
            res.snapshot = buildSnapshotPayload(
              cache,
              result.remainingTabs,
              result.currentWindowId ?? currentWindowId,
              scope,
              ts
            );
          }
          return res;
        });
      }

      case 'TOGGLE_PIN_TAB': {
        return enqueue(async () => {
          const tabId = message.tabId;
          if (typeof tabId !== 'number') return { ok: false, error: '无效的标签页 ID。' };
          const tab = await chromeApi.tabs.get(tabId);
          const updated = await chromeApi.tabs.update(tabId, { pinned: !tab.pinned });
          const light = await loadLightState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          await refreshBadge(liveTabs, currentWindowId, light.settings);
          const res = { ok: true, pinned: Boolean(updated?.pinned ?? !tab.pinned) };
          if (message.includeSnapshot) {
            await loadState();
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, now());
          }
          return res;
        });
      }

      case 'TOGGLE_WHITELIST_DOMAIN': {
        return enqueue(async () => {
          const normalized = normalizeWhitelistPattern(message.domain || '');
          if (!normalized) return { ok: false, error: '无效的域名格式。' };
          const light = await loadLightState();
          const exists = light.settings.whitelist.includes(normalized);
          const nextWhitelist = exists
            ? light.settings.whitelist.filter((item) => item !== normalized)
            : [...light.settings.whitelist, normalized];
          const nextSettings = sanitizeSettings({
            ...light.settings,
            whitelist: nextWhitelist,
          });
          await persistPatch({ [STORAGE_KEYS.settings]: nextSettings });
          const res = { ok: true, whitelisted: !exists, domain: normalized, settings: nextSettings };
          if (message.includeSnapshot) {
            await loadState();
            return attachSnapshotIfRequested(res, message);
          }
          return res;
        });
      }

      case 'RESTORE_ARCHIVE_ITEMS': {
        return enqueue(async () => {
          const state = await loadState();
          const idSet = new Set(Array.isArray(message.ids) ? message.ids : []);
          const items = state.archive.filter((item) => idSet.has(item.id));
          const result = await restoreItemsTx(state, items, {
            keepInArchive: message.keepInArchive,
          });
          const res = { ok: true, restoredCount: result.restoredCount };
          if (message.includeSnapshot && result.liveTabs) {
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(
              cache,
              result.liveTabs,
              result.currentWindowId,
              scope,
              now()
            );
          }
          return res;
        });
      }

      case 'RESTORE_SESSION': {
        return enqueue(async () => {
          const state = await loadState();
          const sessionId = message.sessionId;
          if (!sessionId) return { ok: false, error: '无效的会话 ID。' };
          const items = state.archive.filter((item) => item.sessionId === sessionId);
          const result = await restoreItemsTx(state, items, {
            keepInArchive: message.keepInArchive,
          });
          const res = { ok: true, restoredCount: result.restoredCount };
          if (message.includeSnapshot && result.liveTabs) {
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(
              cache,
              result.liveTabs,
              result.currentWindowId,
              scope,
              now()
            );
          }
          return res;
        });
      }

      case 'RENAME_SESSION': {
        return enqueue(async () => {
          const sessionId = message.sessionId;
          const title = typeof message.title === 'string' ? message.title.trim() : '';
          if (!sessionId || !title) return { ok: false, error: '请输入有效会话名称。' };
          const state = await loadState();
          const nextSessions = state.sessions.map((session) =>
            session.id === sessionId ? { ...session, title } : session
          );
          const nextArchive = state.archive.map((item) =>
            item.sessionId === sessionId ? { ...item, sessionTitle: title } : item
          );
          await persistPatch({
            [STORAGE_KEYS.sessions]: nextSessions,
            [STORAGE_KEYS.archive]: nextArchive,
          });
          return attachSnapshotIfRequested({ ok: true }, message);
        });
      }

      case 'TOGGLE_STAR_ARCHIVE': {
        return enqueue(async () => {
          const id = message.id;
          if (!id) return { ok: false, error: '无效条目 ID。' };
          const state = await loadState();
          let starred = false;
          const nextArchive = state.archive.map((item) => {
            if (item.id !== id) return item;
            starred = !item.starred;
            return { ...item, starred };
          });
          await persistPatch({ [STORAGE_KEYS.archive]: nextArchive });
          return attachSnapshotIfRequested({ ok: true, starred }, message);
        });
      }

      case 'DELETE_ARCHIVE_ITEMS': {
        return enqueue(async () => {
          const idSet = new Set(Array.isArray(message.ids) ? message.ids : []);
          const state = await loadState();
          const nextArchive = state.archive.filter((item) => !idSet.has(item.id));
          const nextSessions = pruneEmptySessions(state.sessions, nextArchive);
          await persistPatch({
            [STORAGE_KEYS.archive]: nextArchive,
            [STORAGE_KEYS.sessions]: nextSessions,
          });
          return attachSnapshotIfRequested({ ok: true }, message);
        });
      }

      case 'DELETE_SESSION': {
        return enqueue(async () => {
          const sessionId = message.sessionId;
          if (!sessionId) return { ok: false, error: '无效会话 ID。' };
          const state = await loadState();
          const nextArchive = state.archive.filter((item) => item.sessionId !== sessionId);
          const nextSessions = state.sessions.filter((session) => session.id !== sessionId);
          await persistPatch({
            [STORAGE_KEYS.archive]: nextArchive,
            [STORAGE_KEYS.sessions]: nextSessions,
          });
          return attachSnapshotIfRequested({ ok: true }, message);
        });
      }

      case 'CLEAR_ARCHIVE': {
        return enqueue(async () => {
          const includeStarred = Boolean(message.includeStarred);
          const state = await loadState();
          const nextArchive = includeStarred
            ? []
            : state.archive.filter((item) => Boolean(item.starred));
          const nextSessions = pruneEmptySessions(state.sessions, nextArchive);
          await persistPatch({
            [STORAGE_KEYS.archive]: nextArchive,
            [STORAGE_KEYS.sessions]: nextSessions,
          });
          return attachSnapshotIfRequested({ ok: true }, message);
        });
      }

      case 'UNDO_LAST_BATCH': {
        return enqueue(async () => {
          const state = await loadState();
          const undo = state.lastUndo;
          if (!undo || (message.undoId && undo.id !== message.undoId)) {
            return { ok: false, error: '没有可撤销的近期操作。' };
          }

          const validWindows = new Set();
          try {
            const windows = await chromeApi.windows.getAll({ populate: false });
            for (const win of windows) {
              if (typeof win?.id === 'number') validWindows.add(win.id);
            }
          } catch {
            // Fall back to current window
          }

          const createSpecs = [];
          for (const tabInfo of undo.tabs || []) {
            if (!tabInfo?.url) continue;
            const createProps = {
              url: tabInfo.url,
              pinned: Boolean(tabInfo.pinned),
              active: false,
            };
            if (typeof tabInfo.windowId === 'number' && validWindows.has(tabInfo.windowId)) {
              createProps.windowId = tabInfo.windowId;
            }
            createSpecs.push(createProps);
          }

          const reopenedCount = await createTabsParallel(createSpecs);

          const createdIdSet = new Set(undo.createdEntryIds || []);
          const nextArchive = state.archive.filter((item) => !createdIdSet.has(item.id));
          let nextSessions = pruneEmptySessions(state.sessions, nextArchive);
          if (undo.sessionId) {
            nextSessions = nextSessions.filter((s) => s.id !== undo.sessionId);
          }

          await persistPatch({
            [STORAGE_KEYS.archive]: nextArchive,
            [STORAGE_KEYS.sessions]: nextSessions,
            [STORAGE_KEYS.lastUndo]: null,
          });

          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          await refreshBadge(liveTabs, currentWindowId, state.settings);

          const res = { ok: true, restoredCount: reopenedCount };
          if (message.includeSnapshot) {
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, now());
          }
          return res;
        });
      }

      case 'CLUSTER_TABS': {
        return enqueue(async () => {
          const ts = now();
          const scope = message.scope === 'all' ? 'all' : 'current';
          const light = await loadLightState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          const targetWindowId = scope === 'all' ? null : currentWindowId;
          const result = await clusterWindows(liveTabs, light.settings, light.managedGroups, {
            windowId: targetWindowId,
            fullReorder: true,
            force: true,
          });
          const finalTabs = result.liveTabs || liveTabs;
          await refreshBadge(finalTabs, currentWindowId, light.settings, ts);
          const res = {
            ok: true,
            changed: result.changed,
            groupedClusters: result.groupedClusters,
            movedCount: result.movedCount,
            ungroupedCount: result.ungroupedCount,
          };
          if (message.includeSnapshot) {
            await loadState();
            res.snapshot = buildSnapshotPayload(cache, finalTabs, currentWindowId, scope, ts);
          }
          return res;
        });
      }

      case 'UNGROUP_AUTO_CLUSTERS': {
        return enqueue(async () => {
          const ts = now();
          const scope = message.scope === 'all' ? 'all' : 'current';
          const light = await loadLightState();
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          const targetWindowId = scope === 'all' ? null : currentWindowId;
          const result = await ungroupAutoClustersInternal(liveTabs, light.managedGroups, {
            windowId: targetWindowId,
          });
          await refreshBadge(result.liveTabs, currentWindowId, light.settings, ts);
          const res = {
            ok: true,
            ungroupedCount: result.ungroupedCount,
          };
          if (message.includeSnapshot) {
            await loadState();
            res.snapshot = buildSnapshotPayload(cache, result.liveTabs, currentWindowId, scope, ts);
          }
          return res;
        });
      }

      case 'UPDATE_SETTINGS': {
        return enqueue(async () => {
          const ts = now();
          const light = await loadLightState();
          const prevSingleNewTab = light.settings.singleNewTab;
          const prevAutoCluster = light.settings.autoCluster;
          const prevClusterMode = light.settings.clusterMode;
          const nextSettings = sanitizeSettings({
            ...light.settings,
            ...(message.patch && typeof message.patch === 'object' ? message.patch : {}),
          });
          await persistPatch({ [STORAGE_KEYS.settings]: nextSettings });
          let liveTabs = await chromeApi.tabs.query({});
          if (!prevSingleNewTab && nextSettings.singleNewTab) {
            const { closedIds, remainingTabs } = await closeDuplicateNewTabs(
              liveTabs,
              nextSettings,
              light.activity
            );
            liveTabs = remainingTabs;
            if (closedIds.length > 0) {
              const nextActivity = reconcileActivity(light.activity, liveTabs, ts);
              await persistPatch({ [STORAGE_KEYS.activity]: nextActivity });
            }
          }
          if (
            nextSettings.autoCluster &&
            (!prevAutoCluster || prevClusterMode !== nextSettings.clusterMode)
          ) {
            const clusterRes = await clusterWindows(liveTabs, nextSettings, cache.managedGroups, {
              fullReorder: true,
            });
            liveTabs = clusterRes.liveTabs || liveTabs;
          }
          const currentWindowId = await getCurrentWindowId(liveTabs);
          await refreshBadge(liveTabs, currentWindowId, nextSettings, ts);
          const res = { ok: true, settings: nextSettings };
          if (message.includeSnapshot) {
            await loadState();
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, ts);
          }
          return res;
        });
      }

      case 'SET_PAUSE': {
        return enqueue(async () => {
          const ts = now();
          const light = await loadLightState();
          const minutes = Number(message.minutes);
          const pausedUntil = Number.isFinite(minutes) && minutes > 0 ? ts + minutes * 60_000 : null;
          const nextSettings = sanitizeSettings({
            ...light.settings,
            pausedUntil,
          });
          await persistPatch({ [STORAGE_KEYS.settings]: nextSettings });
          const liveTabs = await chromeApi.tabs.query({});
          const currentWindowId = await getCurrentWindowId(liveTabs);
          await refreshBadge(liveTabs, currentWindowId, nextSettings, ts);
          const res = {
            ok: true,
            settings: nextSettings,
            isPaused: isAutoArchivePaused(nextSettings, ts),
          };
          if (message.includeSnapshot) {
            await loadState();
            const scope = message.scope === 'all' ? 'all' : 'current';
            res.snapshot = buildSnapshotPayload(cache, liveTabs, currentWindowId, scope, ts);
          }
          return res;
        });
      }

      case 'OPEN_SHORTCUTS_PAGE': {
        await chromeApi.tabs.create({ url: 'chrome://extensions/shortcuts' });
        return { ok: true };
      }

      default:
        return { ok: false, error: `未知操作类型: ${message.type}` };
    }
  }

  return {
    ensureAlarm,
    syncAndRefreshBadge,
    handleInstalled,
    handleStartup,
    handleAlarm,
    handleTabActivated,
    handleTabCreated,
    handleTabUpdated,
    handleTabAttached,
    handleTabRemoved,
    handleTabGroupUpdated,
    handleTabGroupRemoved,
    handleWindowFocusChanged,
    handleCommand,
    handleMessage,
  };
}
