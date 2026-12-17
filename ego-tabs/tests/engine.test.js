import test from 'node:test';
import assert from 'node:assert/strict';

import { ARCHIVE_REASONS, DEFAULT_SETTINGS } from '../core/constants.js';
import {
  getClusterInfo,
  getDisplayDomain,
  getNavigationKey,
  isBlankNewTab,
  isNewTabUrl,
  isSystemUrl,
  isUrlWhitelisted,
  normalizeUrlForDedupe,
  normalizeWhitelistPattern,
  parseTabUrl,
} from '../core/url.js';
import {
  advanceIdleTick,
  analyzeOpenTabs,
  buildDefaultSessionTitle,
  createArchiveEntry,
  getProtectionReason,
  isNewTab,
  mergeIntoArchive,
  planSingletonsToBottom,
  planWindowClusters,
  reconcileActivity,
  sanitizeSettings,
  selectAutoArchiveCandidates,
  selectDuplicateNewTabIds,
} from '../core/engine.js';

test('URL normalization strips trackers and trailing slash while keeping meaningful params and SPA hashes', () => {
  assert.equal(
    normalizeUrlForDedupe('https://Example.com/docs/guide/?utm_source=twitter&id=42&fbclid=abc123#/section'),
    'https://example.com/docs/guide?id=42#/section'
  );
  assert.equal(
    normalizeUrlForDedupe('https://example.com/?spm=123&vd_source=xyz'),
    'https://example.com/'
  );
  assert.equal(
    normalizeUrlForDedupe('https://example.com/path/#'),
    'https://example.com/path'
  );
});

test('System URLs, blank tabs, and subdomain whitelisting work accurately', () => {
  assert.equal(isSystemUrl('chrome://settings'), true);
  assert.equal(isSystemUrl('chrome-extension://abc/popup.html'), true);
  assert.equal(isSystemUrl('about:blank'), true);
  assert.equal(isSystemUrl('https://github.com/openai'), false);

  assert.equal(isBlankNewTab('chrome://newtab/'), true);
  assert.equal(isBlankNewTab('about:newtab'), true);
  assert.equal(isBlankNewTab('https://google.com'), false);

  assert.equal(getDisplayDomain('https://www.github.com/foo'), 'github.com');
  assert.equal(getDisplayDomain('file:///Users/demo/note.html'), '本地文件');
  assert.equal(getNavigationKey('https://docs.python.org/3/library/#json'), 'https://docs.python.org/3/library/');

  assert.equal(normalizeWhitelistPattern('https://*.docs.github.com:8443/path'), 'docs.github.com');
  assert.equal(normalizeWhitelistPattern('www.notion.so/workspace'), 'notion.so');
  assert.equal(isUrlWhitelisted('https://docs.github.com/en/actions', ['github.com']), true);
  assert.equal(isUrlWhitelisted('https://www.github.com/', ['github.com']), true);
  assert.equal(isUrlWhitelisted('https://evilgithub.com/', ['github.com']), false);

  const parsed = parseTabUrl('https://docs.github.com/en?utm_source=x&tab=1#top');
  assert.equal(parsed.domain, 'docs.github.com');
  assert.equal(parsed.normalizedUrl, 'https://docs.github.com/en?tab=1#top');
  assert.equal(parsed.navKey, 'https://docs.github.com/en');
  assert.equal(parseTabUrl('https://docs.github.com/en?utm_source=x&tab=1#top'), parsed);
});

test('advanceIdleTick is sleep-safe: increments by +1 regardless of wall-clock gap and skips active/audible tabs', () => {
  const t0 = 1_700_000_000_000;
  const tabs = [
    { id: 1, windowId: 1, active: true, audible: false, url: 'https://a.com' },
    { id: 2, windowId: 1, active: false, audible: true, url: 'https://music.com' },
    { id: 3, windowId: 1, active: false, audible: false, url: 'https://readlater.com' },
  ];

  const a0 = reconcileActivity({}, tabs, t0);
  assert.equal(a0['1'].idleMinutes, 0);
  assert.equal(a0['2'].idleMinutes, 0);
  assert.equal(a0['3'].idleMinutes, 0);

  // Simulate 5 hours of laptop sleep before next single alarm tick fires
  const tWake = t0 + 5 * 60 * 60_000;
  const a1 = advanceIdleTick(a0, tabs, DEFAULT_SETTINGS, tWake);

  assert.equal(a1['1'].idleMinutes, 0); // active tab reset
  assert.equal(a1['2'].idleMinutes, 0); // audible protected tab not incremented
  assert.equal(a1['3'].idleMinutes, 1); // incremented strictly by +1
});

test('selectAutoArchiveCandidates honors enabled, pause, minOpenTabs per window, protections, and oldest-first ordering', () => {
  const now = 1_700_000_000_000;
  const settings = sanitizeSettings({
    enabled: true,
    idleMinutes: 60,
    minOpenTabs: 3,
    whitelist: ['keep.dev'],
  });

  const tabs = [
    { id: 1, windowId: 10, active: true, url: 'https://active.com' },
    { id: 2, windowId: 10, active: false, pinned: true, url: 'https://pinned.com' },
    { id: 3, windowId: 10, active: false, audible: true, url: 'https://audio.com' },
    { id: 4, windowId: 10, active: false, groupId: 2, url: 'https://grouped.com' },
    { id: 5, windowId: 10, active: false, url: 'https://sub.keep.dev/docs' },
    { id: 6, windowId: 10, active: false, url: 'https://old1.com' },
    { id: 7, windowId: 10, active: false, url: 'https://old2.com' },
    { id: 8, windowId: 10, active: false, url: 'https://fresh.com' },
    { id: 9, windowId: 10, active: false, url: 'chrome://settings' }, // system tab excluded from count
  ];

  // 8 non-system tabs in window 10, minOpenTabs=3 => maxClosable=5
  // Only tabs 6 and 7 are unprotected and >= 60m idle; tab 7 is older (120m vs 80m)
  const activity = {
    2: { idleMinutes: 200, lastActiveAt: now - 200 * 60_000 },
    3: { idleMinutes: 200, lastActiveAt: now - 200 * 60_000 },
    4: { idleMinutes: 200, lastActiveAt: now - 200 * 60_000 },
    5: { idleMinutes: 200, lastActiveAt: now - 200 * 60_000 },
    6: { idleMinutes: 80, lastActiveAt: now - 80 * 60_000 },
    7: { idleMinutes: 120, lastActiveAt: now - 120 * 60_000 },
    8: { idleMinutes: 10, lastActiveAt: now - 10 * 60_000 },
  };

  const candidates = selectAutoArchiveCandidates(tabs, activity, settings, now);
  assert.deepEqual(candidates.map((t) => t.id), [7, 6]);

  // Respects minOpenTabs cap when many tabs are stale
  const tighter = sanitizeSettings({ ...settings, minOpenTabs: 7 });
  const capped = selectAutoArchiveCandidates(tabs, activity, tighter, now);
  assert.deepEqual(capped.map((t) => t.id), [7]);

  // Respects disabled & paused states
  assert.deepEqual(
    selectAutoArchiveCandidates(tabs, activity, { ...settings, enabled: false }, now),
    []
  );
  assert.deepEqual(
    selectAutoArchiveCandidates(tabs, activity, { ...settings, pausedUntil: now + 60_000 }, now),
    []
  );
});

test('analyzeOpenTabs classifies tiers, picks primary duplicate cleanly, and builds crowded domain collapse list', () => {
  const now = 1_700_000_000_000;
  const settings = sanitizeSettings({ idleMinutes: 90, freshMinutes: 15 });
  const tabs = [
    { id: 1, windowId: 1, index: 0, active: true, url: 'https://github.com/a?utm_source=x', title: 'Repo A' },
    { id: 2, windowId: 1, index: 1, active: false, url: 'https://github.com/a', title: 'Repo A Dup' },
    { id: 3, windowId: 1, index: 2, active: false, url: 'https://github.com/b', title: 'Repo B' },
    { id: 4, windowId: 1, index: 3, active: false, url: 'https://docs.rs/tokio', title: 'Tokio' },
    { id: 5, windowId: 2, index: 0, active: false, url: 'https://news.ycombinator.com', title: 'HN' },
  ];
  const activity = {
    1: { idleMinutes: 0, lastActiveAt: now },
    2: { idleMinutes: 25, lastActiveAt: now - 25 * 60_000 },
    3: { idleMinutes: 65, lastActiveAt: now - 65 * 60_000 },
    4: { idleMinutes: 5, lastActiveAt: now - 5 * 60_000 },
    5: { idleMinutes: 70, lastActiveAt: now - 70 * 60_000 },
  };

  const analysis = analyzeOpenTabs(tabs, activity, settings, 1, now, { scope: 'current' });

  const byId = new Map(analysis.items.map((item) => [item.id, item]));
  assert.equal(byId.get(1).tier, 'focus');
  assert.equal(byId.get(4).tier, 'focus'); // 5m < 15m
  assert.equal(byId.get(2).tier, 'cooling'); // 25m
  assert.equal(byId.get(3).tier, 'stale'); // 65m >= max(30, floor(90*0.65)=58)

  assert.deepEqual(analysis.summary.duplicateTabIds, [2]);
  assert.deepEqual(analysis.summary.staleTabIds, [3]);
  assert.deepEqual(analysis.summary.stowOtherTabIds, [2, 3, 4]);
  assert.equal(analysis.summary.currentWindowCount, 4);
  assert.equal(analysis.summary.totalCount, 5);
  assert.equal(analysis.summary.otherWindowCount, 1);

  assert.equal(analysis.crowdedDomains.length, 1);
  assert.equal(analysis.crowdedDomains[0].domain, 'github.com');
  assert.deepEqual(analysis.crowdedDomains[0].keepNewestArchiveIds, [2, 3]);
});

test('mergeIntoArchive deduplicates while preserving starred entries and evicts unstarred first at maxArchiveItems', () => {
  const settings = sanitizeSettings({ dedupeArchive: true, maxArchiveItems: 50 });

  const oldStarred = {
    ...createArchiveEntry({ url: 'https://keep.com/1', title: 'Keep 1' }, { id: 'e1', now: 1000 }),
    starred: true,
  };
  const oldDupStarred = {
    ...createArchiveEntry({ url: 'https://dup.com/page', title: 'Dup Old' }, { id: 'e2', now: 2000 }),
    starred: true,
  };

  // Add 52 unstarred items so total exceeds maxArchiveItems=50
  const unstarredPool = [];
  for (let i = 0; i < 52; i += 1) {
    unstarredPool.push(
      createArchiveEntry(
        { url: `https://unstarred-${i}.com`, title: `Unstarred ${i}` },
        { id: `u-${i}`, now: 3000 + i * 100 }
      )
    );
  }
  unstarredPool.reverse(); // newest first

  const newDup = createArchiveEntry(
    { url: 'https://dup.com/page/?utm_medium=social', title: 'Dup New' },
    { id: 'e5', now: 99_999, reason: ARCHIVE_REASONS.auto }
  );

  const merged = mergeIntoArchive([...unstarredPool, oldDupStarred, oldStarred], [newDup], settings);

  assert.equal(merged.length, 50);
  // Both starred entries (e1 and merged e5 inheriting starred=true) must survive, plus 48 newest unstarred
  assert.equal(merged[0].id, 'e5');
  assert.equal(merged[0].starred, true);
  assert.equal(merged[0].title, 'Dup New');
  assert.equal(merged[merged.length - 1].id, 'e1');
  assert.equal(merged.some((item) => item.id === 'u-0'), false); // oldest unstarred evicted
  assert.equal(merged.some((item) => item.id === 'u-4'), true);

  const sessionTitle = buildDefaultSessionTitle(
    [
      { url: 'https://github.com/a' },
      { url: 'https://github.com/b' },
      { url: 'https://docs.rs/tokio' },
    ],
    new Date(2026, 0, 1, 9, 5).getTime()
  );
  assert.equal(sessionTitle, 'github.com 等 3 个标签 · 09:05');
});

test('isNewTabUrl, isNewTab, and selectDuplicateNewTabIds enforce one chrome://newtab/ per window safely', () => {
  assert.equal(isNewTabUrl('chrome://newtab/'), true);
  assert.equal(isNewTabUrl('chrome://newtab'), true);
  assert.equal(isNewTabUrl('edge://newtab/'), true);
  assert.equal(isNewTabUrl('about:newtab'), true);
  assert.equal(isNewTabUrl('about:blank'), false);
  assert.equal(isNewTabUrl(''), false);
  assert.equal(isNewTabUrl('https://example.com'), false);

  // Brand new tab with pendingUrl=chrome://newtab/ is a new tab
  assert.equal(isNewTab({ id: 1, url: '', pendingUrl: 'chrome://newtab/' }), true);
  // New tab navigating away to a real URL must NOT be treated as a new tab
  assert.equal(isNewTab({ id: 2, url: 'chrome://newtab/', pendingUrl: 'https://github.com/' }), false);
  // Blank popup window must NOT be treated as a new tab
  assert.equal(isNewTab({ id: 3, url: 'about:blank' }), false);

  const settings = sanitizeSettings({ singleNewTab: true, protectPinned: true });
  const tabs = [
    { id: 1, windowId: 10, active: false, pinned: false, url: 'chrome://newtab/' },
    { id: 2, windowId: 10, active: true, pinned: false, url: '', pendingUrl: 'chrome://newtab/' },
    { id: 3, windowId: 10, active: false, pinned: true, url: 'chrome://newtab/' },
    { id: 4, windowId: 10, active: false, pinned: false, url: 'chrome://newtab/', pendingUrl: 'https://example.com' },
    { id: 5, windowId: 20, active: true, pinned: false, url: 'chrome://newtab/' },
  ];

  // Window 10: keeps active new tab #2, protects pinned #3, ignores navigating #4, closes old #1
  // Window 20: only 1 new tab (#5), untouched
  assert.deepEqual(
    selectDuplicateNewTabIds(tabs, settings, { preferredTabId: 2 }),
    [1]
  );

  // When a background new tab is created while an active new tab exists, keep the active one
  const bgDupTabs = [
    { id: 10, windowId: 1, active: true, pinned: false, url: 'chrome://newtab/' },
    { id: 11, windowId: 1, active: false, pinned: false, url: '', pendingUrl: 'chrome://newtab/' },
  ];
  assert.deepEqual(
    selectDuplicateNewTabIds(bgDupTabs, settings, { windowId: 1, preferredTabId: 11 }),
    [11]
  );

  // When multiple inactive new tabs exist, keep the most recently active / newest one
  const inactiveTabs = [
    { id: 20, windowId: 1, active: false, pinned: false, url: 'chrome://newtab/' },
    { id: 21, windowId: 1, active: false, pinned: false, url: 'chrome://newtab/' },
    { id: 22, windowId: 1, active: false, pinned: false, url: 'chrome://newtab/' },
  ];
  assert.deepEqual(
    selectDuplicateNewTabIds(inactiveTabs, settings, {
      activity: {
        20: { lastActiveAt: 1000 },
        21: { lastActiveAt: 3000 },
        22: { lastActiveAt: 2000 },
      },
    }),
    [20, 22]
  );

  // Disabled setting returns empty list
  assert.deepEqual(
    selectDuplicateNewTabIds(tabs, sanitizeSettings({ singleNewTab: false })),
    []
  );
});

test('getClusterInfo groups aliases (ChatGPT) while keeping distinct apps (Gemini vs Google) separate', () => {
  const gpt1 = getClusterInfo('https://chatgpt.com/c/abc');
  const gpt2 = getClusterInfo('https://chat.openai.com/chat');
  assert.deepEqual(gpt1, { key: 'chatgpt.com', label: 'ChatGPT', color: 'green' });
  assert.deepEqual(gpt2, gpt1);

  const gemini = getClusterInfo('https://gemini.google.com/app');
  const google = getClusterInfo('https://www.google.com/search?q=test');
  assert.equal(gemini.label, 'Gemini');
  assert.equal(google.label, 'Google');
  assert.notEqual(gemini.key, google.key);

  assert.equal(getClusterInfo('https://www.nowcoder.com/discuss/1').label, '牛客网');
  assert.equal(getClusterInfo('chrome://newtab/'), null);

  const custom1 = getClusterInfo('https://www.aihero.dev/post');
  const custom2 = getClusterInfo('https://aihero.dev/about');
  assert.equal(custom1.key, 'aihero.dev');
  assert.equal(custom1.color, custom2.color);
});

test('planWindowClusters handles group creation, incremental additions, ungrouping singletons, manual groups, and adjacent mode', () => {
  // 1. Group mode: clusters scattered ChatGPT & Gemini tabs, leaves manual group (50) and pinned untouched
  const tabs = [
    { id: 1, windowId: 1, index: 0, pinned: true, groupId: -1, url: 'https://chatgpt.com/pinned' },
    { id: 2, windowId: 1, index: 1, pinned: false, groupId: -1, url: 'https://chatgpt.com/c/1' },
    { id: 3, windowId: 1, index: 2, pinned: false, groupId: 50, url: 'https://chatgpt.com/manual' }, // manual group!
    { id: 4, windowId: 1, index: 3, pinned: false, groupId: -1, url: 'https://gemini.google.com/app/1' },
    { id: 5, windowId: 1, index: 4, pinned: false, groupId: -1, url: 'https://chatgpt.com/c/2' },
    { id: 6, windowId: 1, index: 5, pinned: false, groupId: -1, url: 'chrome://newtab/' },
    { id: 7, windowId: 1, index: 6, pinned: false, groupId: -1, url: 'https://gemini.google.com/app/2' },
  ];

  const plan = planWindowClusters(tabs, {}, { mode: 'group' });
  assert.equal(plan.groupOps.length, 2);
  assert.deepEqual(plan.groupOps[0], {
    action: 'addToGroup' in plan.groupOps[0] ? 'never' : 'createGroup',
    tabIds: [2, 5],
    key: 'chatgpt.com',
    label: 'ChatGPT',
    color: 'green',
  });
  assert.deepEqual(plan.groupOps[1], {
    action: 'createGroup',
    tabIds: [4, 7],
    key: 'gemini.google.com',
    label: 'Gemini',
    color: 'blue',
  });
  assert.deepEqual(plan.ungroupTabIds, []);

  // 2. Auto-managed group does NOT block idle auto-archive, while manual group DOES
  const managedGroups = { 10: { key: 'chatgpt.com', label: 'ChatGPT', color: 'green', windowId: 1 } };
  const settings = sanitizeSettings({ protectGrouped: true });
  assert.equal(
    getProtectionReason({ id: 2, active: false, groupId: 10, url: 'https://chatgpt.com/c/1' }, settings, null, managedGroups),
    null
  );
  assert.equal(
    getProtectionReason({ id: 3, active: false, groupId: 50, url: 'https://chatgpt.com/manual' }, settings, null, managedGroups),
    'grouped'
  );

  // 3. When a tab in a managed group navigates to a new singleton site, both old lone tab and moved tab get ungrouped
  const navigatedTabs = [
    { id: 2, windowId: 1, index: 0, pinned: false, groupId: 10, url: 'https://chatgpt.com/c/1' },
    { id: 5, windowId: 1, index: 1, pinned: false, groupId: 10, url: 'https://aihero.dev/' },
  ];
  const navPlan = planWindowClusters(navigatedTabs, managedGroups, { mode: 'group' });
  assert.deepEqual(navPlan.groupOps, []);
  assert.deepEqual(navPlan.ungroupTabIds, [2, 5]);

  // 4. Adjacent mode: ungroups managed groups and moves scattered siblings next to their anchor
  const adjTabs = [
    { id: 10, windowId: 1, index: 0, pinned: false, groupId: -1, url: 'https://gemini.google.com/1' },
    { id: 11, windowId: 1, index: 1, pinned: false, groupId: -1, url: 'https://aihero.dev/' },
    { id: 12, windowId: 1, index: 2, pinned: false, groupId: -1, url: 'https://gemini.google.com/2' },
    { id: 13, windowId: 1, index: 3, pinned: false, groupId: -1, url: 'chrome://newtab/' },
    { id: 14, windowId: 1, index: 4, pinned: false, groupId: -1, url: 'https://gemini.google.com/3' },
  ];
  const adjPlan = planWindowClusters(adjTabs, {}, { mode: 'adjacent', fullReorder: true });
  assert.deepEqual(adjPlan.moves, [
    { tabId: 12, index: 1 },
    { tabId: 14, index: 2 },
  ]);

  // 5. planSingletonsToBottom places ungrouped singletons below all groups and chrome://newtab/ at the very bottom
  const mixedTabs = [
    { id: 1, windowId: 1, index: 0, pinned: true, groupId: -1, url: 'https://mail.google.com/' },
    { id: 2, windowId: 1, index: 1, pinned: false, groupId: 10, url: 'https://www.nowcoder.com/1' },
    { id: 3, windowId: 1, index: 2, pinned: false, groupId: 10, url: 'https://www.nowcoder.com/2' },
    { id: 4, windowId: 1, index: 3, pinned: false, groupId: -1, url: 'https://chatgpt.com/c/1' },
    { id: 5, windowId: 1, index: 4, pinned: false, groupId: 20, url: 'https://gemini.google.com/1' },
    { id: 6, windowId: 1, index: 5, pinned: false, groupId: 20, url: 'https://gemini.google.com/2' },
    { id: 7, windowId: 1, index: 6, pinned: false, groupId: -1, url: 'https://aihero.dev/' },
    { id: 8, windowId: 1, index: 7, pinned: false, groupId: -1, url: 'chrome://newtab/' },
  ];
  const bottomMoves = planSingletonsToBottom(mixedTabs, { mode: 'group' });
  assert.deepEqual(bottomMoves, [{ tabId: 4, index: 5 }]);

  // Already aligned -> zero moves (idempotent)
  const alreadyBottom = [
    { id: 2, windowId: 1, index: 0, pinned: false, groupId: 10, url: 'https://www.nowcoder.com/1' },
    { id: 3, windowId: 1, index: 1, pinned: false, groupId: 10, url: 'https://www.nowcoder.com/2' },
    { id: 4, windowId: 1, index: 2, pinned: false, groupId: -1, url: 'https://chatgpt.com/c/1' },
    { id: 8, windowId: 1, index: 3, pinned: false, groupId: -1, url: 'chrome://newtab/' },
  ];
  assert.deepEqual(planSingletonsToBottom(alreadyBottom, { mode: 'group' }), []);
});
