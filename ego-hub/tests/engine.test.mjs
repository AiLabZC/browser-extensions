import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeGridMetrics,
  computeResizeTargetSize,
  findDesktopDropIntent,
  packPageItems,
} from '../src/layout/gridEngine.ts';
import { SPRING_PRESETS, stepSpringState } from '../src/motion/spring.ts';
import { sanitizeHubState } from '../src/storage/hubStorage.ts';

test('packPageItems packs mixed 1x1, 2x1, 1x2, 2x2 tiles accurately with Uint8Array bitmask', () => {
  const metrics = computeGridMetrics(600, 72, 'balanced', true);
  assert.equal(metrics.cols >= 4 && metrics.cols <= 8, true);

  const items = [
    { id: 'a', type: 'site', title: 'A', url: 'https://a.example', size: '2x1' },
    { id: 'b', type: 'site', title: 'B', url: 'https://b.example', size: '1x2' },
    { id: 'c', type: 'site', title: 'C', url: 'https://c.example', size: '1x1' },
    { id: 'd', type: 'folder', title: 'D', size: '2x2', items: [] },
    { id: 'e', type: 'site', title: 'E', url: 'https://e.example', size: '1x1' },
  ];

  const { rects, rows } = packPageItems(items, metrics);
  assert.equal(rects.size, 5);
  assert.equal(rects.get('a').col, 0);
  assert.equal(rects.get('a').row, 0);
  assert.equal(rects.get('a').spanW, 2);
  assert.equal(rects.get('b').col, 2);
  assert.equal(rects.get('b').row, 0);
  assert.equal(rects.get('b').spanH, 2);
  assert.equal(rects.get('c').col, 3);
  assert.equal(rects.get('c').row, 0);

  // Also test dynamic growth beyond initial 32-row Uint8Array buffer
  const many = Array.from({ length: metrics.cols * 40 }, (_, idx) => ({
    id: `m_${idx}`,
    type: 'site',
    title: `M${idx}`,
    url: `https://m${idx}.example`,
    size: '1x1',
  }));
  const largePacked = packPageItems(many, metrics);
  assert.equal(largePacked.rows, 40);
  assert.equal(largePacked.rects.get(`m_${metrics.cols * 39}`).row, 39);
  assert.ok(rows >= 2);
});

test('computeResizeTargetSize and findDesktopDropIntent handle resize thresholds and folder merges', () => {
  const metrics = computeGridMetrics(1000, 72, 'balanced', true);
  assert.equal(computeResizeTargetSize('site', metrics.iconSize, metrics.iconSize, metrics), '1x1');
  assert.equal(
    computeResizeTargetSize('site', metrics.pitchX + metrics.iconSize, metrics.iconSize, metrics),
    '2x1',
  );
  assert.equal(
    computeResizeTargetSize('site', metrics.iconSize, metrics.pitchY + metrics.iconSize, metrics),
    '1x2',
  );
  assert.equal(
    computeResizeTargetSize(
      'folder',
      metrics.pitchX + metrics.iconSize,
      metrics.pitchY + metrics.iconSize,
      metrics,
    ),
    '2x2',
  );

  const items = [
    { id: 's1', type: 'site', title: 'One', url: 'https://one.example', size: '1x1' },
    { id: 's2', type: 'site', title: 'Two', url: 'https://two.example', size: '1x1' },
  ];
  const { rects } = packPageItems(items, metrics);
  const s2Rect = rects.get('s2');

  const mergeIntent = findDesktopDropIntent(
    s2Rect.centerX,
    s2Rect.centerY,
    items[0],
    items,
    rects,
  );
  assert.deepEqual(mergeIntent, { kind: 'merge', targetId: 's2' });

  const reorderIntent = findDesktopDropIntent(
    s2Rect.x + s2Rect.width + 80,
    s2Rect.centerY,
    items[0],
    items,
    rects,
  );
  assert.equal(reorderIntent.kind, 'reorder');
});

test('stepSpringState mutates axis in place until settled', () => {
  const axis = { value: 0, velocity: 0 };
  let settled = false;
  for (let i = 0; i < 300; i += 1) {
    settled = stepSpringState(axis, 240, SPRING_PRESETS.snappy, 1 / 120);
    if (settled) break;
  }
  assert.equal(settled, true);
  assert.equal(axis.value, 240);
  assert.equal(axis.velocity, 0);
});

test('sanitizeHubState preserves v1/v2 dock migration and customWallpaperUrl', () => {
  const migrated = sanitizeHubState({
    version: 1,
    pages: [
      {
        id: 'p1',
        items: [{ id: 'a', type: 'site', title: 'GitHub', url: 'https://github.com', size: '1x1' }],
      },
    ],
    dock: [
      { id: 'dup', type: 'site', title: 'GitHub', url: 'https://www.github.com/', size: '2x1' },
      { id: 'new_d', type: 'site', title: 'DeepSeek', url: 'https://chat.deepseek.com', size: '2x1' },
    ],
    settings: {
      wallpaper: 'custom',
      customWallpaperUrl: 'data:image/webp;base64,AAA',
      showClock: true,
      showSearch: true,
    },
  });

  assert.ok(migrated);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.settings.showClock, false);
  assert.equal(migrated.settings.showSearch, false);
  assert.equal(migrated.settings.wallpaper, 'custom');
  assert.equal(migrated.settings.customWallpaperUrl, 'data:image/webp;base64,AAA');
  assert.equal(migrated.pages[0].items.length, 2);
  assert.equal(migrated.pages[0].items[1].id, 'new_d');
  assert.equal(migrated.pages[0].items[1].size, '1x1');
});
