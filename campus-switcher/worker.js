import {ENTRY_URL, portalURL, portalTabs, capturePortal, switchAccount} from './portal.js';
import {clearKeyCache, openVault, sealVault, unlockVault} from './vault.js';

const {local, session} = chrome.storage;
const statusKey = 'operation';

const mem = {
  loaded: false,
  vault: null,
  config: {},
  material: null,
  operation: undefined,
  accounts: null,
};

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local') {
    if ('vault' in changes) {
      mem.vault = changes.vault.newValue ?? null;
      mem.accounts = null;
    }
    if ('config' in changes) {
      mem.config = changes.config.newValue ?? {};
    }
  } else if (area === 'session') {
    if ('material' in changes) {
      const nextMat = changes.material.newValue ?? null;
      if (nextMat !== mem.material) {
        mem.material = nextMat;
        mem.accounts = null;
        if (!nextMat) clearKeyCache();
      }
    }
    if (statusKey in changes) {
      mem.operation = changes[statusKey].newValue;
    }
  }
});

async function readRaw() {
  if (!mem.loaded) {
    const [{vault = null, config = {}}, {material = null, [statusKey]: operation}] = await Promise.all([
      local.get(['vault', 'config']),
      session.get(['material', statusKey]),
    ]);
    mem.vault = vault;
    mem.config = config;
    mem.material = material;
    mem.operation = operation;
    mem.loaded = true;
  }
  return mem;
}

async function read() {
  await readRaw();
  if (mem.vault && mem.material && !mem.accounts) {
    mem.accounts = await openVault(mem.vault, mem.material);
  } else if (!mem.vault || !mem.material) {
    mem.accounts = null;
  }
  return {
    vault: mem.vault,
    config: mem.config,
    material: mem.material,
    operation: mem.operation,
    accounts: mem.accounts,
  };
}

async function state() {
  const {vault, config, operation, accounts} = await read();
  return {
    hasVault: !!vault,
    config,
    entry: ENTRY_URL,
    operation,
    accounts: accounts?.map(({id, name, user}) => ({id, name, hint: '尾号 ' + user.slice(-4)})) ?? null,
  };
}

function checkedConfig(config) {
  const validSelector = value => typeof value === 'string' && value.length > 0 && value.length <= 1500;
  const url = portalURL(config?.url);
  if (!url) throw new Error('请从校园网门户读取有效的页面地址。');
  if (!validSelector(config.button)) throw new Error('请选择门户上的按钮。');
  if (config.kind === 'login') {
    if (!validSelector(config.user) || !validSelector(config.password)) throw new Error('请选择账号和密码输入框。');
    return {url: url.href, user: config.user, password: config.password, button: config.button};
  }
  if (config.kind === 'online') return {url: url.href, button: config.button};
  throw new Error('未知的页面类型。');
}

async function change(message) {
  if (message.type === 'lock') {
    mem.material = null;
    mem.accounts = null;
    mem.operation = undefined;
    clearKeyCache();
    await session.remove(['material', statusKey]);
    return;
  }

  if (message.type === 'saveConfig') {
    const raw = await readRaw();
    const nextConfig = {...raw.config, [message.settings.kind]: checkedConfig(message.settings)};
    await local.set({config: nextConfig});
    mem.config = nextConfig;
    await session.remove(statusKey);
    mem.operation = undefined;
    return;
  }

  const data = await read();
  switch (message.type) {
    case 'unlock': {
      if (data.accounts) return;
      if (typeof message.passphrase !== 'string' || message.passphrase.length < 10 || message.passphrase.length > 128) {
        throw new Error('请输入 10 至 128 个字符的解锁口令。');
      }
      const {vault, material, accounts} = await unlockVault(message.passphrase, data.vault);
      if (!data.vault) {
        await local.set({vault});
        mem.vault = vault;
      }
      await session.set({material});
      mem.material = material;
      mem.accounts = accounts;
      return;
    }
    case 'saveAccount': {
      if (!data.accounts) throw new Error('请先解锁保险库。');
      const name = message.account?.name?.trim();
      const user = message.account?.user?.trim();
      const password = message.account?.password;
      if (!name || name.length > 40 || !user || user.length > 128 || !password || password.length > 256) {
        throw new Error('请填写有效的名称、校园网账号和密码。');
      }
      if (data.accounts.some(account => account.user === user)) throw new Error('该账号已保存。');
      const accounts = [...data.accounts, {id: crypto.randomUUID(), name, user, password}];
      const nextVault = await sealVault(data.vault.salt, data.material, accounts);
      await local.set({vault: nextVault});
      mem.vault = nextVault;
      mem.accounts = accounts;
      return;
    }
    case 'deleteAccount': {
      if (!data.accounts) throw new Error('请先解锁保险库。');
      const accounts = data.accounts.filter(account => account.id !== message.id);
      const nextVault = await sealVault(data.vault.salt, data.material, accounts);
      await local.set({vault: nextVault});
      mem.vault = nextVault;
      mem.accounts = accounts;
      if (data.operation?.id === message.id) {
        await session.remove(statusKey);
        mem.operation = undefined;
      }
      return;
    }
    case 'switch': {
      const account = data.accounts?.find(item => item.id === message.id);
      if (!account) throw new Error('请先解锁并选择已保存的账号。');
      if (!data.config.login || !data.config.online) throw new Error('请先配置登录页和在线页。');
      const update = (text, phase) => {
        const op = {text, phase, id: account.id, at: Date.now()};
        mem.operation = op;
        return session.set({[statusKey]: op});
      };
      try {
        const result = await switchAccount(data.config, {user: account.user, password: account.password},
          text => update(text, 'working'));
        await update(result, 'done');
      } catch (error) {
        const text = /Cannot access|Cannot find|No frame|Receiving end/i.test(error.message)
          ? '浏览器无法读取门户，请检查地址和扩展的网站访问权限。' : error.message;
        await update(text, 'error');
      }
      return;
    }
    default:
      throw new Error('未知操作。');
  }
}

async function handle(message) {
  switch (message.type) {
    case 'state':
      return state();
    case 'tabs':
      return (await portalTabs()).map(({id, url, title}) => ({id, url, title}));
    case 'capture':
      return capturePortal(message.tabId);
    case 'openPortal': {
      const tab = (await portalTabs())[0];
      if (tab) await chrome.tabs.update(tab.id, {active: true});
      else await chrome.tabs.create({url: ENTRY_URL});
      return;
    }
    default:
      return navigator.locks.request('portal-settings', {ifAvailable: true}, async lock => {
        if (!lock) throw new Error('正在执行另一项操作，请稍后再试。');
        return change(message);
      });
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  handle(message).then(
    data => respond({ok: true, data}),
    error => respond({ok: false, error: error.message}),
  );
  return true;
});
