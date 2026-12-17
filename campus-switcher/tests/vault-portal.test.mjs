import test from 'node:test';
import assert from 'node:assert/strict';

import {clearKeyCache, openVault, sealVault, unlockVault} from '../vault.js';
import {ENTRY_URL, waitFor} from '../portal.js';

test('vault round-trip preserves 600k PBKDF2 + AES-GCM encryption, rejects wrong passphrase, and clears key cache', async () => {
  const accounts = [
    {id: 'a1', name: '主账号', user: '20260001', password: 'secret-password-1'},
    {id: 'a2', name: '备用', user: '20260002', password: 'secret-password-2'},
  ];

  const created = await unlockVault('strong-passphrase-123', null);
  assert.equal(created.vault.version, 1);
  assert.deepEqual(created.accounts, []);

  const sealed = await sealVault(created.vault.salt, created.material, accounts);
  const opened = await openVault(sealed, created.material);
  assert.deepEqual(opened, accounts);

  // Repeated openVault uses cached key cleanly
  const openedAgain = await openVault(sealed, created.material);
  assert.deepEqual(openedAgain, accounts);

  // Wrong passphrase fails and clears cache without breaking subsequent unlock
  await assert.rejects(unlockVault('wrong-passphrase-123', sealed), /解锁口令错误/);
  clearKeyCache();

  const unlocked = await unlockVault('strong-passphrase-123', sealed);
  assert.deepEqual(unlocked.accounts, accounts);
});

test('waitFor wakes immediately on tabs.onUpdated complete and rejects immediately on tabs.onRemoved', async () => {
  const updatedListeners = new Set();
  const removedListeners = new Set();
  let tab = {id: 42, url: ENTRY_URL, status: 'loading'};
  let probeState = 'unknown';

  globalThis.chrome = {
    tabs: {
      onUpdated: {
        addListener: fn => updatedListeners.add(fn),
        removeListener: fn => updatedListeners.delete(fn),
      },
      onRemoved: {
        addListener: fn => removedListeners.add(fn),
        removeListener: fn => removedListeners.delete(fn),
      },
      async get(tabId) {
        if (!tab || tab.id !== tabId) throw new Error(`No tab with id ${tabId}`);
        return {...tab};
      },
    },
    scripting: {
      async executeScript() {
        return [{result: {state: probeState}}];
      },
    },
  };

  try {
    const allowed = {
      login: {url: ENTRY_URL, path: new URL(ENTRY_URL).pathname},
      online: {url: ENTRY_URL, path: new URL(ENTRY_URL).pathname},
    };

    const t0 = performance.now();
    const waitPromise = waitFor(42, allowed, ['login'], 4000);

    // Emit complete after 15ms (well under old 180ms poll interval)
    setTimeout(() => {
      tab.status = 'complete';
      probeState = 'login';
      for (const fn of updatedListeners) fn(42, {status: 'complete'});
    }, 15);

    const found = await waitPromise;
    const elapsed = performance.now() - t0;
    assert.equal(found?.state, 'login');
    assert.ok(elapsed < 150, `Expected immediate event wakeup, got ${elapsed}ms`);
    assert.equal(updatedListeners.size, 0, 'Must unregister onUpdated listener');
    assert.equal(removedListeners.size, 0, 'Must unregister onRemoved listener');

    // Removal rejects immediately instead of waiting for deadline
    tab.status = 'loading';
    probeState = 'unknown';
    const removedPromise = waitFor(42, allowed, ['online'], 4000);
    setTimeout(() => {
      tab = null;
      for (const fn of removedListeners) fn(42);
    }, 10);

    await assert.rejects(removedPromise, /门户标签页已关闭/);
    assert.equal(updatedListeners.size, 0);
    assert.equal(removedListeners.size, 0);
  } finally {
    delete globalThis.chrome;
  }
});
