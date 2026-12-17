import test from 'node:test';
import assert from 'node:assert/strict';

import { ALARM_NAME, STORAGE_KEYS } from '../core/constants.js';
import { createTabController } from '../core/controller.js';

function createMockChrome({ initialTabs = [], initialGroups = [], windows = [{ id: 1, focused: true }], storageSeed = {} } = {}) {
  const store = { ...storageSeed };
  let nextTabId = 100;
  let nextGroupId = 500;
  let tabs = initialTabs.map((t, idx) => ({
    index: idx,
    groupId: -1,
    pinned: false,
    audible: false,
    ...t,
  }));
  const tabGroups = new Map(initialGroups.map((g) => [g.id, { ...g }]));
  const openWindows = windows.map((w) => ({ ...w }));
  const alarms = new Map();
  const removedBatches = [];
  const createdTabs = [];
  const badgeCalls = [];
  let failNextStorageSet = false;

  function reindexWindow(winId) {
    let idx = 0;
    for (const t of tabs) {
      if (t.windowId === winId) {
        t.index = idx++;
      }
    }
  }

  function pruneEmptyGroups() {
    const used = new Set(tabs.filter((t) => t.groupId >= 0).map((t) => t.groupId));
    for (const gid of Array.from(tabGroups.keys())) {
      if (!used.has(gid)) tabGroups.delete(gid);
    }
  }

  const getCalls = [];
  const chromeApi = {
    storage: {
      local: {
        async get(keys) {
          getCalls.push(Array.isArray(keys) ? [...keys] : keys);
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) {
              if (Object.hasOwn(store, k)) out[k] = structuredClone(store[k]);
            }
            return out;
          }
          return structuredClone(store);
        },
        async set(patch) {
          if (failNextStorageSet) {
            failNextStorageSet = false;
            throw new Error('Disk quota exceeded');
          }
          for (const [k, v] of Object.entries(patch)) {
            store[k] = structuredClone(v);
          }
        },
      },
    },
    tabs: {
      async query(queryInfo = {}) {
        return tabs
          .filter((t) => (queryInfo.windowId !== undefined ? t.windowId === queryInfo.windowId : true))
          .map((t) => ({ ...t }));
      },
      async get(tabId) {
        const found = tabs.find((t) => t.id === tabId);
        if (!found) throw new Error(`No tab with id ${tabId}`);
        return { ...found };
      },
      async create(props) {
        const created = {
          id: nextTabId++,
          windowId: props.windowId ?? openWindows[0]?.id ?? 1,
          index: tabs.length,
          active: Boolean(props.active),
          pinned: Boolean(props.pinned),
          audible: false,
          groupId: -1,
          url: props.url,
          title: props.url,
        };
        if (created.active) {
          for (const t of tabs) {
            if (t.windowId === created.windowId) t.active = false;
          }
        }
        tabs.push(created);
        createdTabs.push(created);
        return { ...created };
      },
      async update(tabId, props) {
        const found = tabs.find((t) => t.id === tabId);
        if (!found) throw new Error(`No tab with id ${tabId}`);
        if (props.active) {
          for (const t of tabs) {
            if (t.windowId === found.windowId) t.active = false;
          }
        }
        Object.assign(found, props);
        return { ...found };
      },
      async remove(ids) {
        const list = Array.isArray(ids) ? ids : [ids];
        removedBatches.push(list);
        const missing = list.some((id) => !tabs.some((t) => t.id === id));
        if (missing) {
          throw new Error('Some tabs missing');
        }
        const removeSet = new Set(list);
        const affectedWins = new Set(tabs.filter((t) => removeSet.has(t.id)).map((t) => t.windowId));
        tabs = tabs.filter((t) => !removeSet.has(t.id));
        for (const winId of affectedWins) reindexWindow(winId);
        pruneEmptyGroups();
      },
      async group({ tabIds, groupId, createProperties } = {}) {
        const list = Array.isArray(tabIds) ? tabIds : [tabIds];
        const firstTab = tabs.find((t) => t.id === list[0]);
        if (!firstTab) throw new Error('Tab not found');
        const winId = createProperties?.windowId ?? firstTab.windowId;
        const gid = typeof groupId === 'number' ? groupId : nextGroupId++;
        if (!tabGroups.has(gid)) {
          tabGroups.set(gid, { id: gid, windowId: winId, title: '', color: 'grey', collapsed: false });
        }
        const idSet = new Set(list);
        for (const t of tabs) {
          if (idSet.has(t.id)) t.groupId = gid;
        }
        // Keep grouped tabs contiguous in their window (matching Chrome behavior)
        const winTabs = tabs.filter((t) => t.windowId === winId);
        const otherTabs = tabs.filter((t) => t.windowId !== winId);
        const firstGIdx = winTabs.findIndex((t) => t.groupId === gid);
        const inGroup = winTabs.filter((t) => t.groupId === gid);
        const notInGroup = winTabs.filter((t) => t.groupId !== gid);
        const insertAt = Math.min(Math.max(0, firstGIdx), notInGroup.length);
        notInGroup.splice(insertAt, 0, ...inGroup);
        tabs = [...otherTabs, ...notInGroup];
        reindexWindow(winId);
        pruneEmptyGroups();
        return gid;
      },
      async ungroup(tabIds) {
        const list = Array.isArray(tabIds) ? tabIds : [tabIds];
        const idSet = new Set(list);
        for (const t of tabs) {
          if (idSet.has(t.id)) t.groupId = -1;
        }
        pruneEmptyGroups();
      },
      async move(tabId, { index }) {
        const target = tabs.find((t) => t.id === tabId);
        if (!target) throw new Error(`No tab ${tabId}`);
        const winId = target.windowId;
        const winTabs = tabs.filter((t) => t.windowId === winId);
        const otherTabs = tabs.filter((t) => t.windowId !== winId);
        const curIdx = winTabs.findIndex((t) => t.id === tabId);
        const [moved] = winTabs.splice(curIdx, 1);
        const clamped = Math.max(0, Math.min(index, winTabs.length));
        winTabs.splice(clamped, 0, moved);
        tabs = [...otherTabs, ...winTabs];
        reindexWindow(winId);
        return { ...moved };
      },
    },
    tabGroups: {
      async query(queryInfo = {}) {
        return Array.from(tabGroups.values())
          .filter((g) => (queryInfo.windowId !== undefined ? g.windowId === queryInfo.windowId : true))
          .map((g) => ({ ...g }));
      },
      async update(groupId, props) {
        const g = tabGroups.get(groupId);
        if (!g) throw new Error(`No group ${groupId}`);
        Object.assign(g, props);
        return { ...g };
      },
    },
    windows: {
      async getLastFocused() {
        const focused = openWindows.find((w) => w.focused) || openWindows[0];
        if (!focused) throw new Error('No windows');
        return { ...focused };
      },
      async getAll() {
        return openWindows.map((w) => ({ ...w }));
      },
      async update(windowId, props) {
        for (const w of openWindows) {
          if (props.focused) w.focused = w.id === windowId;
        }
      },
    },
    alarms: {
      async get(name) {
        return alarms.get(name) || null;
      },
      async create(name, info) {
        alarms.set(name, { name, ...info });
      },
    },
    action: {
      async setBadgeText(info) {
        badgeCalls.push({ kind: 'text', ...info });
      },
      async setBadgeBackgroundColor(info) {
        badgeCalls.push({ kind: 'color', ...info });
      },
      async setBadgeTextColor(info) {
        badgeCalls.push({ kind: 'textColor', ...info });
      },
    },
  };

  return {
    chromeApi,
    getStore: () => structuredClone(store),
    getTabs: () => tabs.map((t) => ({ ...t })),
    getTabGroups: () => Array.from(tabGroups.values()).map((g) => ({ ...g })),
    getRemovedBatches: () => removedBatches,
    getCreatedTabs: () => createdTabs,
    getAlarms: () => alarms,
    getGetCalls: () => getCalls,
    getBadgeCalls: () => badgeCalls,
    getLastBadge: () => ({
      text: [...badgeCalls].reverse().find((c) => c.kind === 'text')?.text,
      color: [...badgeCalls].reverse().find((c) => c.kind === 'color')?.color,
    }),
    failNextStorageSetOnce: () => {
      failNextStorageSet = true;
    },
  };
}

test('Archive-before-close invariant: if storage.local.set fails, tabs.remove is never called', async () => {
  const clock = 1_700_000_000_000;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, active: true, url: 'https://active.com', title: 'Active' },
      { id: 2, windowId: 1, active: false, url: 'https://stale.com', title: 'Stale' },
    ],
    storageSeed: {
      [STORAGE_KEYS.settings]: { idleMinutes: 5, minOpenTabs: 1 },
      [STORAGE_KEYS.activity]: {
        2: { firstSeenAt: clock - 10_000, lastActiveAt: clock - 10_000, idleMinutes: 5 },
      },
    },
  });

  const controller = createTabController(mock.chromeApi, { now: () => clock });
  mock.failNextStorageSetOnce();

  await assert.rejects(controller.handleAlarm({ name: ALARM_NAME }), /Disk quota exceeded/);
  assert.equal(mock.getRemovedBatches().length, 0);
  assert.equal(mock.getTabs().length, 2);
});

test('Full auto-archive alarm tick, badge update, and restore flow', async () => {
  let clock = 1_700_000_000_000;
  let idSeq = 1;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, active: true, url: 'https://focus.com', title: 'Focus' },
      { id: 2, windowId: 1, active: false, url: 'https://old1.com', title: 'Old 1' },
      { id: 3, windowId: 1, active: false, url: 'https://old2.com', title: 'Old 2' },
    ],
    storageSeed: {
      [STORAGE_KEYS.settings]: { idleMinutes: 10, minOpenTabs: 2, badgeThreshold: 3 },
      [STORAGE_KEYS.activity]: {
        2: { firstSeenAt: clock - 9 * 60_000, lastActiveAt: clock - 9 * 60_000, idleMinutes: 9 },
        3: { firstSeenAt: clock - 5 * 60_000, lastActiveAt: clock - 5 * 60_000, idleMinutes: 5 },
      },
    },
  });

  const controller = createTabController(mock.chromeApi, {
    now: () => clock,
    randomId: () => `id-${idSeq++}`,
  });

  await controller.handleInstalled();
  assert.ok(mock.getAlarms().has(ALARM_NAME));
  assert.equal(mock.getLastBadge().text, '3');
  assert.equal(mock.getLastBadge().color, '#ca3214'); // >= badgeThreshold (3)

  // Tick once -> tab 2 reaches 10 idleMinutes and gets archived (minOpenTabs=2 leaves tabs 1 & 3)
  clock += 60_000;
  const tickResult = await controller.handleAlarm({ name: ALARM_NAME });
  assert.equal(tickResult.archivedCount, 1);
  assert.deepEqual(mock.getTabs().map((t) => t.id), [1, 3]);
  assert.equal(mock.getLastBadge().text, '2');
  assert.equal(mock.getLastBadge().color, '#31312e'); // below badgeThreshold

  const store = mock.getStore();
  assert.equal(store[STORAGE_KEYS.archive].length, 1);
  assert.equal(store[STORAGE_KEYS.archive][0].url, 'https://old1.com');
  assert.equal(store[STORAGE_KEYS.stats].totalAutoArchived, 1);

  // Restore archived item and verify removal from archive + stat update
  const restoreRes = await controller.handleMessage({
    type: 'RESTORE_ARCHIVE_ITEMS',
    ids: [store[STORAGE_KEYS.archive][0].id],
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.restoredCount, 1);
  assert.equal(mock.getStore()[STORAGE_KEYS.archive].length, 0);
  assert.equal(mock.getStore()[STORAGE_KEYS.stats].totalRestored, 1);
});

test('Dedupe, domain collapse, stow session, rename, restore, and undo batch flows', async () => {
  const clock = 1_700_000_000_000;
  let idSeq = 1;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, index: 0, active: true, url: 'https://github.com/main', title: 'GitHub Main' },
      { id: 2, windowId: 1, index: 1, active: false, url: 'https://github.com/main?utm_source=x', title: 'GitHub Dup' },
      { id: 3, windowId: 1, index: 2, active: false, url: 'https://github.com/issues', title: 'GitHub Issues' },
      { id: 4, windowId: 1, index: 3, active: false, url: 'https://docs.rs/serde', title: 'Serde' },
      { id: 5, windowId: 1, index: 4, active: false, pinned: true, url: 'https://mail.example.com', title: 'Mail' },
    ],
  });

  const controller = createTabController(mock.chromeApi, {
    now: () => clock,
    randomId: () => `id-${idSeq++}`,
  });

  // 1. Dedupe removes tab 2
  const dedupeRes = await controller.handleMessage({ type: 'DEDUPE_TABS', scope: 'current' });
  assert.equal(dedupeRes.ok, true);
  assert.equal(dedupeRes.archivedCount, 1);
  assert.deepEqual(mock.getTabs().map((t) => t.id), [1, 3, 4, 5]);

  // 2. Undo restores tab 2 and removes the created archive entry
  const undoDedupe = await controller.handleMessage({
    type: 'UNDO_LAST_BATCH',
    undoId: dedupeRes.undoId,
  });
  assert.equal(undoDedupe.ok, true);
  assert.equal(undoDedupe.restoredCount, 1);
  assert.equal(mock.getStore()[STORAGE_KEYS.archive].length, 0);
  assert.equal(mock.getTabs().length, 5);

  // 3. Domain collapse on github.com keeps active tab 1 and archives others
  const collapseRes = await controller.handleMessage({
    type: 'COLLAPSE_DOMAIN',
    domain: 'github.com',
    scope: 'current',
  });
  assert.equal(collapseRes.ok, true);
  assert.equal(collapseRes.archivedCount, 2); // tabs 2 & 3 (or restored dup & tab 3)

  // Undo collapse so tabs are back for stow test
  await controller.handleMessage({ type: 'UNDO_LAST_BATCH', undoId: collapseRes.undoId });

  // 4. Stow other tabs via command keeps active (1) & pinned (5), packs remaining into session
  const stowRes = await controller.handleCommand('stow-other-tabs');
  assert.equal(stowRes.ok, true);
  assert.equal(stowRes.archivedCount, 3);
  assert.deepEqual(mock.getTabs().map((t) => t.id), [1, 5]);

  const storeAfterStow = mock.getStore();
  assert.equal(storeAfterStow[STORAGE_KEYS.sessions].length, 1);
  const sessionId = storeAfterStow[STORAGE_KEYS.sessions][0].id;

  // Rename session
  const renameRes = await controller.handleMessage({
    type: 'RENAME_SESSION',
    sessionId,
    title: '研发调研任务',
  });
  assert.equal(renameRes.ok, true);
  assert.equal(mock.getStore()[STORAGE_KEYS.sessions][0].title, '研发调研任务');

  // Restore entire session
  const restoreSessionRes = await controller.handleMessage({
    type: 'RESTORE_SESSION',
    sessionId,
  });
  assert.equal(restoreSessionRes.ok, true);
  assert.equal(restoreSessionRes.restoredCount, 3);
  assert.equal(mock.getStore()[STORAGE_KEYS.sessions].length, 0);
});

test('Whitelist toggle, pause/resume badge updates, and concurrent event serialization', async () => {
  let clock = 1_700_000_000_000;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, active: true, url: 'https://example.com', title: 'Example' },
      { id: 2, windowId: 1, active: false, url: 'https://other.com', title: 'Other' },
    ],
  });

  const controller = createTabController(mock.chromeApi, { now: () => clock });

  // Concurrent updates serialize safely
  await Promise.all([
    controller.handleTabActivated({ tabId: 1, windowId: 1 }),
    controller.handleMessage({ type: 'TOGGLE_WHITELIST_DOMAIN', domain: 'https://www.example.com/a' }),
    controller.handleMessage({ type: 'SET_PAUSE', minutes: 60 }),
  ]);

  const snapshot = await controller.handleMessage({ type: 'GET_SNAPSHOT', scope: 'current' });
  assert.equal(snapshot.ok, true);
  assert.deepEqual(snapshot.settings.whitelist, ['example.com']);
  assert.equal(snapshot.isPaused, true);
  assert.equal(mock.getLastBadge().text, '⏸2');
  assert.equal(mock.getLastBadge().color, '#7c7b74');

  // Resume clears pause
  await controller.handleMessage({ type: 'SET_PAUSE', minutes: 0 });
  assert.equal(mock.getLastBadge().text, '2');
  assert.equal(mock.getLastBadge().color, '#31312e');
});

test('Selective light storage reads, badge diffing, and single-round-trip includeSnapshot', async () => {
  const clock = 1_700_000_000_000;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, active: true, url: 'https://a.com', title: 'A' },
      { id: 2, windowId: 1, active: false, url: 'https://b.com', title: 'B' },
    ],
    storageSeed: {
      [STORAGE_KEYS.settings]: { idleMinutes: 90, minOpenTabs: 1 },
      [STORAGE_KEYS.archive]: [{ id: 'arch-1', url: 'https://old.com', domain: 'old.com', title: 'Old', archivedAt: clock - 1000 }],
    },
  });

  const controller = createTabController(mock.chromeApi, { now: () => clock });
  await controller.handleTabActivated({ tabId: 1, windowId: 1 });

  // Light load must NOT touch archive/sessions/stats/lastUndo
  assert.equal(mock.getGetCalls().length, 1);
  assert.deepEqual(mock.getGetCalls()[0], [
    STORAGE_KEYS.settings,
    STORAGE_KEYS.activity,
    STORAGE_KEYS.managedGroups,
  ]);

  const badgeCountAfterFirst = mock.getBadgeCalls().length;
  // Idle alarm tick with 0 candidates uses cached light state (0 storage.get calls) and skips unchanged badge updates
  await controller.handleAlarm({ name: ALARM_NAME });
  assert.equal(mock.getGetCalls().length, 1);
  assert.equal(mock.getBadgeCalls().length, badgeCountAfterFirst);

  // Single-round-trip mutation with includeSnapshot returns full snapshot directly
  const res = await controller.handleMessage({
    type: 'ARCHIVE_TABS',
    tabIds: [2],
    includeSnapshot: true,
    scope: 'current',
  });
  assert.equal(res.ok, true);
  assert.equal(res.archivedCount, 1);
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.archive.length, 2);
  assert.equal(res.snapshot.items.length, 1);
});

test('Single chrome://newtab/ enforcement across create, update, attach, and settings toggle without archiving', async () => {
  const clock = 1_700_000_000_000;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, index: 0, active: false, url: 'https://github.com', title: 'GitHub' },
      { id: 2, windowId: 1, index: 1, active: false, url: 'chrome://newtab/', title: '新标签页' },
      { id: 3, windowId: 2, index: 0, active: true, url: 'chrome://newtab/', title: '新标签页' },
    ],
    windows: [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ],
  });

  const controller = createTabController(mock.chromeApi, { now: () => clock });
  await controller.handleInstalled();

  // 1. Creating a new active chrome://newtab/ in window 1 closes old #2 and keeps the new tab (and window 2's #3)
  const created = await mock.chromeApi.tabs.create({
    windowId: 1,
    active: true,
    url: '',
  });
  // Simulate Chromium pendingUrl on newly opened newtab
  await mock.chromeApi.tabs.update(created.id, { pendingUrl: 'chrome://newtab/' });
  const createdTab = await mock.chromeApi.tabs.get(created.id);
  await controller.handleTabCreated(createdTab);

  assert.deepEqual(
    mock.getTabs().map((t) => t.id),
    [1, 3, created.id]
  );
  // Never pollutes archive with system newtab entries
  assert.equal((mock.getStore()[STORAGE_KEYS.archive] || []).length, 0);

  // 2. Navigating an existing tab (#1) to chrome://newtab/ closes the previous newtab (created.id)
  await mock.chromeApi.tabs.update(created.id, { active: false, url: 'chrome://newtab/', pendingUrl: '' });
  await mock.chromeApi.tabs.update(1, { active: true, url: 'chrome://newtab/', pendingUrl: '' });
  const navTab = await mock.chromeApi.tabs.get(1);
  await controller.handleTabUpdated(1, { url: 'chrome://newtab/' }, navTab);
  assert.deepEqual(
    mock.getTabs().map((t) => t.id),
    [1, 3]
  );

  // 3. Dragging window 2's newtab (#3) into window 1 closes duplicate in window 1
  await mock.chromeApi.tabs.update(1, { active: false });
  await mock.chromeApi.tabs.update(3, { windowId: 1, active: true });
  await controller.handleTabAttached(3, { newWindowId: 1, newPosition: 1 });
  assert.deepEqual(
    mock.getTabs().map((t) => t.id),
    [3]
  );

  // 4. Turning singleNewTab off allows multiple newtabs, then turning it back on cleans up duplicates immediately
  await controller.handleMessage({ type: 'UPDATE_SETTINGS', patch: { singleNewTab: false } });
  const extraNewTab = await mock.chromeApi.tabs.create({
    windowId: 1,
    active: true,
    url: 'chrome://newtab/',
  });
  await controller.handleTabCreated(extraNewTab);
  assert.deepEqual(
    mock.getTabs().map((t) => t.id),
    [3, extraNewTab.id]
  );

  const reenableRes = await controller.handleMessage({
    type: 'UPDATE_SETTINGS',
    patch: { singleNewTab: true },
    includeSnapshot: true,
  });
  assert.equal(reenableRes.ok, true);
  assert.equal(reenableRes.settings.singleNewTab, true);
  assert.deepEqual(
    mock.getTabs().map((t) => t.id),
    [extraNewTab.id]
  );
});

test('Auto-clustering groups same-site tabs (ChatGPT, Gemini) in tab bar, cleans up singletons, and supports adjacent mode', async () => {
  const clock = 1_700_000_000_000;
  const mock = createMockChrome({
    initialTabs: [
      { id: 1, windowId: 1, index: 0, active: false, url: 'https://chatgpt.com/c/1', title: 'GPT 1' },
      { id: 2, windowId: 1, index: 1, active: false, url: 'https://gemini.google.com/app/1', title: 'Gemini 1' },
      { id: 3, windowId: 1, index: 2, active: false, url: 'https://aihero.dev/', title: 'AI Hero' },
      { id: 4, windowId: 1, index: 3, active: true, url: 'https://chatgpt.com/c/2', title: 'GPT 2' },
      { id: 5, windowId: 1, index: 4, active: false, url: 'chrome://newtab/', title: '新标签页' },
    ],
  });

  const controller = createTabController(mock.chromeApi, { now: () => clock });
  await controller.handleInstalled();

  // 1. Both ChatGPT tabs (#1 and #4) are immediately clustered into a green 'ChatGPT' tab group
  const groupsAfterInstall = mock.getTabGroups();
  assert.equal(groupsAfterInstall.length, 1);
  assert.equal(groupsAfterInstall[0].title, 'ChatGPT');
  assert.equal(groupsAfterInstall[0].color, 'green');
  const gptGroupId = groupsAfterInstall[0].id;
  const gptTabs = mock.getTabs().filter((t) => t.groupId === gptGroupId);
  assert.deepEqual(gptTabs.map((t) => t.id), [1, 4]);
  // Adjacent indices in tab bar!
  assert.equal(Math.abs(gptTabs[0].index - gptTabs[1].index), 1);

  // 2. Opening a 3rd ChatGPT tab joins the existing 'ChatGPT' group cleanly
  const gpt3 = await mock.chromeApi.tabs.create({
    windowId: 1,
    active: true,
    url: 'https://chat.openai.com/c/3',
  });
  await controller.handleTabCreated(gpt3);
  const gptTabs3 = mock.getTabs().filter((t) => t.groupId === gptGroupId);
  assert.deepEqual(gptTabs3.map((t) => t.id), [1, 4, gpt3.id]);

  // 3. Closing 2 of the 3 ChatGPT tabs auto-ungroups the lone remaining ChatGPT tab
  await mock.chromeApi.tabs.remove([4, gpt3.id]);
  await controller.handleTabRemoved(4, { windowId: 1, isWindowClosing: false });
  await controller.handleTabRemoved(gpt3.id, { windowId: 1, isWindowClosing: false });
  assert.equal(mock.getTabGroups().length, 0);
  assert.equal(mock.getTabs().find((t) => t.id === 1).groupId, -1);

  // 4. Opening a 2nd Gemini tab clusters both Gemini tabs; switching to 'adjacent' mode ungroups & keeps them adjacent
  const gem2 = await mock.chromeApi.tabs.create({
    windowId: 1,
    active: true,
    url: 'https://gemini.google.com/app/2',
  });
  await controller.handleTabCreated(gem2);
  assert.equal(mock.getTabGroups().length, 1);
  assert.equal(mock.getTabGroups()[0].title, 'Gemini');

  const switchRes = await controller.handleMessage({
    type: 'UPDATE_SETTINGS',
    patch: { clusterMode: 'adjacent' },
    includeSnapshot: true,
  });
  assert.equal(switchRes.ok, true);
  assert.equal(mock.getTabGroups().length, 0);
  const gemTabs = mock.getTabs().filter((t) => t.url.includes('gemini.google.com'));
  assert.equal(Math.abs(gemTabs[0].index - gemTabs[1].index), 1);

  // 5. Switching back to 'group' mode re-creates the Gemini group, and singletons (<=1) sit at the bottom
  await controller.handleMessage({ type: 'UPDATE_SETTINGS', patch: { clusterMode: 'group' } });
  assert.equal(mock.getTabGroups().length, 1);
  const orderedWithGroup = mock.getTabs().sort((a, b) => a.index - b.index);
  // Gemini group tabs (2, gem2.id) come first at indices 0,1; singletons (1, 3) below; chrome://newtab/ (5) at very bottom
  assert.deepEqual(orderedWithGroup.slice(0, 2).map((t) => t.id), [2, gem2.id]);
  assert.equal(orderedWithGroup[orderedWithGroup.length - 1].id, 5);
  assert.ok(orderedWithGroup.slice(2).every((t) => t.groupId === -1));

  // UNGROUP_AUTO_CLUSTERS dissolves the group on demand
  const ungroupRes = await controller.handleMessage({
    type: 'UNGROUP_AUTO_CLUSTERS',
    scope: 'current',
    includeSnapshot: true,
  });
  assert.equal(ungroupRes.ok, true);
  assert.equal(ungroupRes.ungroupedCount, 2);
  assert.equal(mock.getTabGroups().length, 0);
  assert.equal(ungroupRes.snapshot.autoGroupCount, 0);
});
