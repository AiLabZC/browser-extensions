import { CLUSTER_MODES, DEFAULT_SETTINGS, ARCHIVE_REASONS } from './constants.js';
import {
  getClusterInfo,
  isNewTabUrl,
  isSystemUrl,
  isUrlWhitelisted,
  normalizeWhitelistPattern,
  parseTabUrl,
} from './url.js';

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function getTabUrl(tab) {
  if (!tab) return '';
  return (tab.url || tab.pendingUrl || '').trim();
}

export function isNewTab(tab) {
  if (!tab) return false;
  const pending = typeof tab.pendingUrl === 'string' ? tab.pendingUrl.trim() : '';
  if (pending) {
    return isNewTabUrl(pending);
  }
  const url = typeof tab.url === 'string' ? tab.url.trim() : '';
  return isNewTabUrl(url);
}

export function sanitizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const whitelistInput = Array.isArray(src.whitelist) ? src.whitelist : DEFAULT_SETTINGS.whitelist;
  const seen = new Set();
  const whitelist = [];
  for (let i = 0; i < whitelistInput.length; i += 1) {
    const normalized = normalizeWhitelistPattern(whitelistInput[i]);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      whitelist.push(normalized);
    }
  }

  const pausedUntil =
    typeof src.pausedUntil === 'number' && Number.isFinite(src.pausedUntil) && src.pausedUntil > 0
      ? src.pausedUntil
      : null;

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_SETTINGS.enabled,
    pausedUntil,
    idleMinutes: clampInt(src.idleMinutes, DEFAULT_SETTINGS.idleMinutes, 5, 4320),
    minOpenTabs: clampInt(src.minOpenTabs, DEFAULT_SETTINGS.minOpenTabs, 1, 50),
    freshMinutes: clampInt(src.freshMinutes, DEFAULT_SETTINGS.freshMinutes, 3, 120),
    badgeThreshold: clampInt(src.badgeThreshold, DEFAULT_SETTINGS.badgeThreshold, 3, 99),
    protectPinned:
      src.protectPinned !== undefined ? Boolean(src.protectPinned) : DEFAULT_SETTINGS.protectPinned,
    protectAudible:
      src.protectAudible !== undefined ? Boolean(src.protectAudible) : DEFAULT_SETTINGS.protectAudible,
    protectGrouped:
      src.protectGrouped !== undefined ? Boolean(src.protectGrouped) : DEFAULT_SETTINGS.protectGrouped,
    singleNewTab:
      src.singleNewTab !== undefined ? Boolean(src.singleNewTab) : DEFAULT_SETTINGS.singleNewTab,
    autoCluster:
      src.autoCluster !== undefined ? Boolean(src.autoCluster) : DEFAULT_SETTINGS.autoCluster,
    clusterMode: CLUSTER_MODES.includes(src.clusterMode)
      ? src.clusterMode
      : DEFAULT_SETTINGS.clusterMode,
    dedupeArchive:
      src.dedupeArchive !== undefined ? Boolean(src.dedupeArchive) : DEFAULT_SETTINGS.dedupeArchive,
    removeFromArchiveOnRestore:
      src.removeFromArchiveOnRestore !== undefined
        ? Boolean(src.removeFromArchiveOnRestore)
        : DEFAULT_SETTINGS.removeFromArchiveOnRestore,
    maxArchiveItems: clampInt(src.maxArchiveItems, DEFAULT_SETTINGS.maxArchiveItems, 50, 2000),
    whitelist,
  };
}

export function isAutoArchivePaused(settings, now = Date.now()) {
  return Boolean(settings?.pausedUntil && settings.pausedUntil > now);
}

export function reconcileActivity(prevActivity = {}, liveTabs = [], now = Date.now()) {
  const prev = prevActivity && typeof prevActivity === 'object' ? prevActivity : {};
  const next = {};

  for (let i = 0; i < liveTabs.length; i += 1) {
    const tab = liveTabs[i];
    if (!tab || typeof tab.id !== 'number') continue;
    const key = String(tab.id);
    const existing = prev[key] || prev[tab.id];
    const navKey = parseTabUrl(getTabUrl(tab)).navKey;

    if (!existing) {
      next[key] = {
        firstSeenAt: now,
        lastActiveAt: now,
        idleMinutes: 0,
        navKey,
      };
      continue;
    }

    if (tab.active) {
      next[key] = {
        firstSeenAt: typeof existing.firstSeenAt === 'number' ? existing.firstSeenAt : now,
        lastActiveAt: now,
        idleMinutes: 0,
        navKey: navKey || existing.navKey || '',
      };
      continue;
    }

    next[key] = {
      firstSeenAt: typeof existing.firstSeenAt === 'number' ? existing.firstSeenAt : now,
      lastActiveAt: typeof existing.lastActiveAt === 'number' ? existing.lastActiveAt : now,
      idleMinutes:
        typeof existing.idleMinutes === 'number' && existing.idleMinutes >= 0
          ? existing.idleMinutes
          : 0,
      navKey: navKey || existing.navKey || '',
    };
  }

  return next;
}

/**
 * Sleep-safe +1 minute increment per alarm tick.
 * Never derives idle duration from raw wall-clock deltas so closing the laptop
 * lid will not cause a mass archive burst upon wake.
 */
export function advanceIdleTick(prevActivity = {}, liveTabs = [], settings = DEFAULT_SETTINGS, now = Date.now()) {
  const next = reconcileActivity(prevActivity, liveTabs, now);

  for (let i = 0; i < liveTabs.length; i += 1) {
    const tab = liveTabs[i];
    if (!tab || typeof tab.id !== 'number') continue;
    if (tab.active) continue;
    if (tab.audible && settings?.protectAudible) continue;

    const key = String(tab.id);
    const entry = next[key];
    if (entry) {
      next[key] = {
        ...entry,
        idleMinutes: entry.idleMinutes + 1,
      };
    }
  }

  return next;
}

export function getProtectionReason(
  tab,
  settings = DEFAULT_SETTINGS,
  preParsed = null,
  managedGroupIds = null
) {
  if (!tab) return 'system';
  if (tab.active) return 'active';
  const info = preParsed || parseTabUrl(getTabUrl(tab));
  if (info.isSystem) return 'system';
  if (tab.pinned && settings.protectPinned) return 'pinned';
  if (tab.audible && settings.protectAudible) return 'audible';
  if (typeof tab.groupId === 'number' && tab.groupId >= 0 && settings.protectGrouped) {
    const isAutoManaged =
      managedGroupIds instanceof Set
        ? managedGroupIds.has(tab.groupId) || managedGroupIds.has(String(tab.groupId))
        : managedGroupIds && typeof managedGroupIds === 'object'
          ? Object.hasOwn(managedGroupIds, tab.groupId) ||
            Object.hasOwn(managedGroupIds, String(tab.groupId))
          : false;
    if (!isAutoManaged) {
      return 'grouped';
    }
  }
  if (isUrlWhitelisted(info.url, settings.whitelist, info)) return 'whitelist';
  return null;
}

export function selectAutoArchiveCandidates(
  liveTabs = [],
  activity = {},
  settings = DEFAULT_SETTINGS,
  now = Date.now(),
  { managedGroups = null } = {}
) {
  if (!settings?.enabled || isAutoArchivePaused(settings, now)) {
    return [];
  }

  const byWindow = new Map();
  for (let i = 0; i < liveTabs.length; i += 1) {
    const tab = liveTabs[i];
    if (!tab || typeof tab.id !== 'number') continue;
    const winId = tab.windowId ?? 0;
    let list = byWindow.get(winId);
    if (!list) {
      list = [];
      byWindow.set(winId, list);
    }
    list.push(tab);
  }

  const candidates = [];

  for (const winTabs of byWindow.values()) {
    let nonSystemCount = 0;
    for (let i = 0; i < winTabs.length; i += 1) {
      if (!isSystemUrl(getTabUrl(winTabs[i]))) nonSystemCount += 1;
    }
    const maxClosable = Math.max(0, nonSystemCount - settings.minOpenTabs);
    if (maxClosable === 0) continue;

    const eligible = [];
    for (let i = 0; i < winTabs.length; i += 1) {
      const tab = winTabs[i];
      if (getProtectionReason(tab, settings, null, managedGroups) !== null) continue;
      const record = activity?.[tab.id] || activity?.[String(tab.id)];
      const idleMinutes = record?.idleMinutes ?? 0;
      if (idleMinutes >= settings.idleMinutes) {
        eligible.push(tab);
      }
    }

    eligible.sort((a, b) => {
      const recA = activity?.[a.id] || activity?.[String(a.id)];
      const recB = activity?.[b.id] || activity?.[String(b.id)];
      const idleDiff = (recB?.idleMinutes ?? 0) - (recA?.idleMinutes ?? 0);
      if (idleDiff !== 0) return idleDiff;
      const activeDiff = (recA?.lastActiveAt ?? 0) - (recB?.lastActiveAt ?? 0);
      if (activeDiff !== 0) return activeDiff;
      return a.id - b.id;
    });

    for (let i = 0; i < maxClosable && i < eligible.length; i += 1) {
      candidates.push(eligible[i]);
    }
  }

  return candidates;
}

/**
 * Select duplicate new-tab IDs to close so each browser window keeps at most
 * one unpinned chrome://newtab/ (or edge://newtab / about:newtab).
 * Prefers keeping the active / newly triggered new tab so omnibox focus stays intact.
 */
export function selectDuplicateNewTabIds(
  liveTabs = [],
  settings = DEFAULT_SETTINGS,
  { windowId = null, preferredTabId = null, activity = {} } = {}
) {
  if (!settings?.singleNewTab) return [];

  const byWindow = new Map();
  for (let i = 0; i < liveTabs.length; i += 1) {
    const tab = liveTabs[i];
    if (!tab || typeof tab.id !== 'number') continue;
    if (windowId !== null && windowId !== undefined && tab.windowId !== windowId) {
      continue;
    }
    if (tab.pinned && settings.protectPinned) continue;
    if (!isNewTab(tab)) continue;

    const winId = tab.windowId ?? 0;
    let list = byWindow.get(winId);
    if (!list) {
      list = [];
      byWindow.set(winId, list);
    }
    list.push(tab);
  }

  const duplicateIds = [];
  for (const newTabs of byWindow.values()) {
    if (newTabs.length < 2) continue;

    let keepTab = null;
    if (typeof preferredTabId === 'number') {
      const preferred = newTabs.find((tab) => tab.id === preferredTabId);
      if (preferred && preferred.active) {
        keepTab = preferred;
      }
    }

    if (!keepTab) {
      const activeTabs = newTabs.filter((tab) => tab.active);
      if (activeTabs.length > 0) {
        activeTabs.sort((a, b) => b.id - a.id);
        keepTab = activeTabs[0];
      }
    }

    if (!keepTab) {
      const sorted = [...newTabs].sort((a, b) => {
        const recA = activity?.[a.id] || activity?.[String(a.id)];
        const recB = activity?.[b.id] || activity?.[String(b.id)];
        const activeDiff = (recB?.lastActiveAt ?? 0) - (recA?.lastActiveAt ?? 0);
        if (activeDiff !== 0) return activeDiff;
        return b.id - a.id;
      });
      keepTab = sorted[0];
    }

    for (let i = 0; i < newTabs.length; i += 1) {
      if (newTabs[i].id !== keepTab.id) {
        duplicateIds.push(newTabs[i].id);
      }
    }
  }

  return duplicateIds;
}

function isManagedGroupId(managedGroups, groupId) {
  if (typeof groupId !== 'number' || groupId < 0 || !managedGroups) return false;
  return Object.hasOwn(managedGroups, groupId) || Object.hasOwn(managedGroups, String(groupId));
}

function getManagedGroupRecord(managedGroups, groupId) {
  if (!isManagedGroupId(managedGroups, groupId)) return null;
  return managedGroups[String(groupId)] || managedGroups[groupId] || null;
}

/**
 * Plan deterministic tab-bar clustering operations for a single browser window.
 *
 * - Leaves pinned tabs and user-created manual tab groups completely untouched.
 * - Never puts system pages (like chrome://newtab/) into site groups; if a tab
 *   inside an auto-managed group navigates to a system page, it gets ungrouped.
 * - In 'group' mode: sites with >= 2 tabs get a native Chrome Tab Group with
 *   site label & color; sites dropping to 1 tab are automatically ungrouped.
 * - In 'adjacent' mode: ungroups any auto-managed groups and moves same-site
 *   tabs next to each other without creating Chrome Tab Groups.
 */
export function planWindowClusters(
  windowTabs = [],
  managedGroups = {},
  { mode = 'group', focusTabId = null, fullReorder = false } = {}
) {
  const ordered = [...windowTabs]
    .filter((tab) => tab && typeof tab.id === 'number')
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const groupOps = [];
  const ungroupTabIds = [];
  const moves = [];

  if (mode === 'adjacent') {
    const eligibleById = new Map();
    const clusterOrder = [];
    const clusters = new Map();

    for (let i = 0; i < ordered.length; i += 1) {
      const tab = ordered[i];
      const inManaged = isManagedGroupId(managedGroups, tab.groupId);
      if (inManaged) {
        ungroupTabIds.push(tab.id);
      }
      if (tab.pinned) continue;
      const inManualGroup = typeof tab.groupId === 'number' && tab.groupId >= 0 && !inManaged;
      if (inManualGroup) continue;

      const info = getClusterInfo(getTabUrl(tab));
      if (!info) continue;
      eligibleById.set(tab.id, info);
      let bucket = clusters.get(info.key);
      if (!bucket) {
        bucket = { info, tabs: [] };
        clusters.set(info.key, bucket);
        clusterOrder.push(bucket);
      }
      bucket.tabs.push(tab);
    }

    if (fullReorder) {
      const sim = ordered.map((tab, pos) => ({
        id: tab.id,
        index: typeof tab.index === 'number' ? tab.index : pos,
      }));

      for (let c = 0; c < clusterOrder.length; c += 1) {
        const bucket = clusterOrder[c];
        if (bucket.tabs.length < 2) continue;

        const positions = bucket.tabs
          .map((t) => sim.findIndex((item) => item.id === t.id))
          .filter((p) => p >= 0)
          .sort((a, b) => a - b);
        if (positions.length < 2) continue;

        const anchorPos = positions[0];
        for (let k = 1; k < positions.length; k += 1) {
          const tabId = sim[positions[k]].id;
          const curPos = sim.findIndex((item) => item.id === tabId);
          const targetPos = anchorPos + k;
          if (curPos !== targetPos) {
            const targetIndex = sim[targetPos]?.index ?? targetPos;
            moves.push({ tabId, index: targetIndex });
            const [moved] = sim.splice(curPos, 1);
            sim.splice(targetPos, 0, moved);
            for (let idx = 0; idx < sim.length; idx += 1) {
              sim[idx].index = idx;
            }
          }
        }
      }
    } else if (typeof focusTabId === 'number' && eligibleById.has(focusTabId)) {
      const focusInfo = eligibleById.get(focusTabId);
      const focusPos = ordered.findIndex((t) => t.id === focusTabId);
      if (focusPos >= 0) {
        const prevTab = ordered[focusPos - 1];
        const nextTab = ordered[focusPos + 1];
        const alreadyAdjacent =
          (prevTab && eligibleById.get(prevTab.id)?.key === focusInfo.key) ||
          (nextTab && eligibleById.get(nextTab.id)?.key === focusInfo.key);

        if (!alreadyAdjacent) {
          let lastSiblingPos = -1;
          for (let i = 0; i < ordered.length; i += 1) {
            if (i === focusPos) continue;
            if (eligibleById.get(ordered[i].id)?.key === focusInfo.key) {
              lastSiblingPos = i;
            }
          }
          if (lastSiblingPos >= 0) {
            const siblingIndex = ordered[lastSiblingPos].index ?? lastSiblingPos;
            const targetIndex = focusPos < lastSiblingPos ? siblingIndex : siblingIndex + 1;
            moves.push({ tabId: focusTabId, index: targetIndex });
          }
        }
      }
    }

    return { groupOps, ungroupTabIds, moves };
  }

  // Default: 'group' mode (Chrome native Tab Groups for sites with >= 2 tabs)
  const clusters = new Map();
  const clusterOrder = [];
  const managedCountsByKey = new Map();

  for (let i = 0; i < ordered.length; i += 1) {
    const tab = ordered[i];
    const inManaged = isManagedGroupId(managedGroups, tab.groupId);
    if (tab.pinned) continue;
    const inManualGroup = typeof tab.groupId === 'number' && tab.groupId >= 0 && !inManaged;
    if (inManualGroup) continue;

    const info = getClusterInfo(getTabUrl(tab));
    if (!info) {
      if (inManaged) {
        ungroupTabIds.push(tab.id);
      }
      continue;
    }

    let bucket = clusters.get(info.key);
    if (!bucket) {
      bucket = { info, tabs: [] };
      clusters.set(info.key, bucket);
      clusterOrder.push(bucket);
    }
    bucket.tabs.push(tab);

    if (inManaged) {
      const rec = getManagedGroupRecord(managedGroups, tab.groupId);
      if (rec && rec.key === info.key) {
        let gidCounts = managedCountsByKey.get(info.key);
        if (!gidCounts) {
          gidCounts = new Map();
          managedCountsByKey.set(info.key, gidCounts);
        }
        gidCounts.set(tab.groupId, (gidCounts.get(tab.groupId) || 0) + 1);
      }
    }
  }

  for (let i = 0; i < clusterOrder.length; i += 1) {
    const { info, tabs } = clusterOrder[i];
    if (tabs.length >= 2) {
      let existingGid = null;
      const gidCounts = managedCountsByKey.get(info.key);
      if (gidCounts && gidCounts.size > 0) {
        let bestCount = -1;
        for (const [gid, count] of gidCounts.entries()) {
          if (count > bestCount) {
            bestCount = count;
            existingGid = gid;
          }
        }
      }

      if (existingGid !== null) {
        const missingIds = tabs.filter((t) => t.groupId !== existingGid).map((t) => t.id);
        if (missingIds.length > 0) {
          groupOps.push({
            action: 'addToGroup',
            groupId: existingGid,
            tabIds: missingIds,
            key: info.key,
            label: info.label,
            color: info.color,
          });
        }
      } else {
        groupOps.push({
          action: 'createGroup',
          tabIds: tabs.map((t) => t.id),
          key: info.key,
          label: info.label,
          color: info.color,
        });
      }
    } else if (tabs.length === 1) {
      const loneTab = tabs[0];
      if (isManagedGroupId(managedGroups, loneTab.groupId)) {
        ungroupTabIds.push(loneTab.id);
      }
    }
  }

  return { groupOps, ungroupTabIds, moves };
}

/**
 * Plan minimal chrome.tabs.move operations so all unpinned unclustered tabs
 * (single-tab sites <= 1 and system tabs like chrome://newtab/) sit at the
 * bottom/end of the tab strip below all clustered groups, with system/newtab
 * tabs at the very bottom.
 */
export function planSingletonsToBottom(
  windowTabs = [],
  { mode = 'group', managedGroups = {} } = {}
) {
  const ordered = [...windowTabs]
    .filter((tab) => tab && typeof tab.id === 'number')
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  if (ordered.length < 2) return [];

  let clusterCounts = null;
  if (mode === 'adjacent') {
    clusterCounts = new Map();
    for (let i = 0; i < ordered.length; i += 1) {
      const tab = ordered[i];
      if (tab.pinned) continue;
      const inManual =
        typeof tab.groupId === 'number' &&
        tab.groupId >= 0 &&
        !isManagedGroupId(managedGroups, tab.groupId);
      if (inManual) continue;
      const info = getClusterInfo(getTabUrl(tab));
      if (!info) continue;
      clusterCounts.set(info.key, (clusterCounts.get(info.key) || 0) + 1);
    }
  }

  let hasClustered = false;
  const normalSingletons = [];
  const systemSingletons = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const tab = ordered[i];
    if (tab.pinned) continue;

    if (mode === 'adjacent') {
      const inManual =
        typeof tab.groupId === 'number' &&
        tab.groupId >= 0 &&
        !isManagedGroupId(managedGroups, tab.groupId);
      const info = !inManual ? getClusterInfo(getTabUrl(tab)) : null;
      const isClustered = inManual || Boolean(info && (clusterCounts.get(info.key) || 0) >= 2);
      if (isClustered) {
        hasClustered = true;
      } else if (isSystemUrl(getTabUrl(tab))) {
        systemSingletons.push(tab.id);
      } else {
        normalSingletons.push(tab.id);
      }
    } else {
      const isGrouped = typeof tab.groupId === 'number' && tab.groupId >= 0;
      if (isGrouped) {
        hasClustered = true;
      } else if (isSystemUrl(getTabUrl(tab))) {
        systemSingletons.push(tab.id);
      } else {
        normalSingletons.push(tab.id);
      }
    }
  }

  if (!hasClustered) return [];

  const desiredTail = [...normalSingletons, ...systemSingletons];
  if (desiredTail.length === 0) return [];

  const sim = ordered.map((tab) => tab.id);

  let suffixLen = 0;
  while (
    suffixLen < desiredTail.length &&
    sim[sim.length - 1 - suffixLen] === desiredTail[desiredTail.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const toMove = desiredTail.slice(0, desiredTail.length - suffixLen);
  if (toMove.length === 0) return [];

  const moves = [];
  const targetPos = sim.length - 1 - suffixLen;
  for (let i = 0; i < toMove.length; i += 1) {
    const tabId = toMove[i];
    const curPos = sim.indexOf(tabId);
    if (curPos < 0 || curPos === targetPos) continue;
    moves.push({ tabId, index: targetPos });
    sim.splice(curPos, 1);
    sim.splice(targetPos, 0, tabId);
  }

  return moves;
}

function classifyTier(tab, idleMinutes, protectionReason, settings) {
  if (tab.active || tab.pinned || tab.audible || idleMinutes < settings.freshMinutes) {
    return 'focus';
  }
  const staleThreshold = Math.max(
    settings.freshMinutes + 15,
    Math.floor(settings.idleMinutes * 0.65)
  );
  if (!protectionReason && idleMinutes >= staleThreshold) {
    return 'stale';
  }
  return 'cooling';
}

function comparePrimaryCopy(a, b) {
  if (a.active !== b.active) return a.active ? -1 : 1;
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.isCurrentWindow !== b.isCurrentWindow) return a.isCurrentWindow ? -1 : 1;
  if (a.idleMinutes !== b.idleMinutes) return a.idleMinutes - b.idleMinutes;
  if (a.lastActiveAt !== b.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
  return a.index - b.index;
}

function enrichSingleTab(
  tab,
  activity,
  settings,
  currentWindowId,
  now,
  managedGroups = null
) {
  const url = getTabUrl(tab);
  const parsed = parseTabUrl(url);
  const record = activity?.[tab.id] || activity?.[String(tab.id)];
  const idleMinutes = tab.active ? 0 : record?.idleMinutes ?? 0;
  const lastActiveAt = tab.active ? now : record?.lastActiveAt ?? now;
  const protectionReason = getProtectionReason(tab, settings, parsed, managedGroups);
  const minutesUntilArchive =
    protectionReason === null ? Math.max(0, settings.idleMinutes - idleMinutes) : null;
  const isCurrentWindow =
    currentWindowId === null || currentWindowId === undefined
      ? true
      : tab.windowId === currentWindowId;

  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index ?? 0,
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    audible: Boolean(tab.audible),
    groupId: typeof tab.groupId === 'number' ? tab.groupId : -1,
    url,
    normalizedUrl: parsed.normalizedUrl,
    title: (tab.title || '').trim() || parsed.domain || url || '未命名标签页',
    domain: parsed.domain,
    favIconUrl: tab.favIconUrl || '',
    isSystem: parsed.isSystem,
    idleMinutes,
    lastActiveAt,
    protectionReason,
    minutesUntilArchive,
    tier: classifyTier(tab, idleMinutes, protectionReason, settings),
    isDuplicate: false,
    isCurrentWindow,
    _hostname: parsed.hostname,
    _strippedHost: parsed.strippedHost,
  };
}

function computeDuplicates(targetItems) {
  const byNormalizedUrl = new Map();
  for (let i = 0; i < targetItems.length; i += 1) {
    const item = targetItems[i];
    if (item.isSystem || !item.normalizedUrl) continue;
    let group = byNormalizedUrl.get(item.normalizedUrl);
    if (!group) {
      group = [];
      byNormalizedUrl.set(item.normalizedUrl, group);
    }
    group.push(item);
  }

  const duplicateTabIds = [];
  for (const group of byNormalizedUrl.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort(comparePrimaryCopy);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i].protectionReason === null) {
        sorted[i].isDuplicate = true;
        duplicateTabIds.push(sorted[i].id);
      }
    }
  }
  return duplicateTabIds;
}

export function analyzeOpenTabs(
  liveTabs = [],
  activity = {},
  settings = DEFAULT_SETTINGS,
  currentWindowId = null,
  now = Date.now(),
  { scope = 'current', managedGroups = null } = {}
) {
  const safeSettings = sanitizeSettings(settings);
  const allItems = [];
  const currentWindowItems = [];
  const stowOtherTabIds = [];
  let currentWindowCount = 0;
  let totalCount = 0;

  for (let i = 0; i < liveTabs.length; i += 1) {
    const tab = liveTabs[i];
    if (!tab || typeof tab.id !== 'number') continue;
    const item = enrichSingleTab(tab, activity, safeSettings, currentWindowId, now, managedGroups);
    allItems.push(item);
    if (!item.isSystem) totalCount += 1;
    if (item.isCurrentWindow) {
      currentWindowItems.push(item);
      if (!item.isSystem) {
        currentWindowCount += 1;
        if (!item.active && !(item.pinned && safeSettings.protectPinned) && !(item.audible && safeSettings.protectAudible)) {
          stowOtherTabIds.push(item.id);
        }
      }
    }
  }

  const otherWindowCount = Math.max(0, totalCount - currentWindowCount);
  const useAll = scope === 'all' || currentWindowId === null || currentWindowId === undefined;
  const items = useAll ? allItems : currentWindowItems;

  const duplicateTabIds = computeDuplicates(items);

  // Domain aggregation on non-system tabs in current scope
  const domainMap = new Map();
  const staleTabIds = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.tier === 'stale' && item.protectionReason === null) {
      staleTabIds.push(item.id);
    }
    if (item.isSystem) continue;
    let group = domainMap.get(item.domain);
    if (!group) {
      group = [];
      domainMap.set(item.domain, group);
    }
    group.push(item);
  }

  const domainGroups = [];
  for (const [domain, groupTabs] of domainMap.entries()) {
    const sortedTabs = [...groupTabs].sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.idleMinutes !== b.idleMinutes) return a.idleMinutes - b.idleMinutes;
      return b.lastActiveAt - a.lastActiveAt;
    });

    const primary = sortedTabs[0];
    const keepNewestArchiveIds = [];
    for (let i = 1; i < sortedTabs.length; i += 1) {
      if (sortedTabs[i].id !== primary.id && sortedTabs[i].protectionReason === null) {
        keepNewestArchiveIds.push(sortedTabs[i].id);
      }
    }

    domainGroups.push({
      domain,
      count: sortedTabs.length,
      freshestIdleMinutes: primary?.idleMinutes ?? 0,
      whitelisted: primary
        ? isUrlWhitelisted(primary.url, safeSettings.whitelist, {
            hostname: primary._hostname,
            strippedHost: primary._strippedHost,
          })
        : false,
      tabs: sortedTabs,
      keepNewestArchiveIds,
    });
  }

  domainGroups.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.freshestIdleMinutes !== b.freshestIdleMinutes) {
      return a.freshestIdleMinutes - b.freshestIdleMinutes;
    }
    return a.domain.localeCompare(b.domain);
  });

  const crowdedDomains = domainGroups.filter((group) => group.count >= 3);

  return {
    items,
    allItems,
    domainGroups,
    crowdedDomains,
    summary: {
      duplicateTabIds,
      staleTabIds,
      stowOtherTabIds,
      currentWindowCount,
      totalCount,
      otherWindowCount,
    },
  };
}

export function createArchiveEntry(
  tab,
  { reason = ARCHIVE_REASONS.manual, now = Date.now(), sessionId = null, sessionTitle = null, id } = {}
) {
  const url = getTabUrl(tab);
  const parsed = parseTabUrl(url);
  return {
    id: id || `${now}-${Math.random().toString(36).slice(2, 9)}`,
    url,
    normalizedUrl: parsed.normalizedUrl,
    title: (tab?.title || '').trim() || parsed.domain || url || '未命名标签页',
    domain: parsed.domain,
    favIconUrl: tab?.favIconUrl || '',
    archivedAt: now,
    reason,
    starred: false,
    sessionId: sessionId || null,
    sessionTitle: sessionTitle || null,
  };
}

export function mergeIntoArchive(
  existingArchive = [],
  newEntries = [],
  settings = DEFAULT_SETTINGS
) {
  const safeSettings = sanitizeSettings(settings);
  const combined = [...newEntries, ...(Array.isArray(existingArchive) ? existingArchive : [])];

  let deduped = combined;
  if (safeSettings.dedupeArchive) {
    const map = new Map();
    for (let i = 0; i < combined.length; i += 1) {
      const entry = combined[i];
      if (!entry) continue;
      const key = entry.normalizedUrl || entry.url;
      if (!key) continue;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, { ...entry });
      } else if (entry.starred && !existing.starred) {
        existing.starred = true;
      }
    }
    deduped = Array.from(map.values());
  }

  deduped.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  const starred = [];
  const unstarred = [];
  for (let i = 0; i < deduped.length; i += 1) {
    const entry = deduped[i];
    if (entry.starred) starred.push(entry);
    else unstarred.push(entry);
  }

  const remainingQuota = Math.max(0, safeSettings.maxArchiveItems - starred.length);
  const kept = [...starred, ...unstarred.slice(0, remainingQuota)];
  kept.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  return kept;
}

export function buildDefaultSessionTitle(tabs = [], now = Date.now()) {
  const date = new Date(now);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const timeLabel = `${hh}:${mm}`;

  const counts = new Map();
  let validCount = 0;
  for (let i = 0; i < tabs.length; i += 1) {
    const url = getTabUrl(tabs[i]);
    const parsed = parseTabUrl(url);
    if (parsed.isSystem) continue;
    validCount += 1;
    counts.set(parsed.domain, (counts.get(parsed.domain) || 0) + 1);
  }

  if (validCount === 0) {
    return `任务快照 · ${timeLabel}`;
  }

  const sortedDomains = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  const topDomain = sortedDomains[0]?.[0];
  if (topDomain && sortedDomains.length === 1) {
    return `${topDomain} (${validCount} 个标签) · ${timeLabel}`;
  }
  if (topDomain) {
    return `${topDomain} 等 ${validCount} 个标签 · ${timeLabel}`;
  }
  return `任务快照 (${validCount} 个标签) · ${timeLabel}`;
}
