export const ORIGIN = 'http://172.19.254.102:8080';
const MATCH = 'http://172.19.254.102/*';
export const ENTRY_URL = ORIGIN + '/portal/customPage/pcLogin.jsp';

export function portalURL(value) {
  try {
    const url = new URL(value);
    if (url.origin === ORIGIN && !url.username && !url.password) return url;
  } catch {
    // The portal address must be absolute.
  }
  return null;
}

const path = value => portalURL(value)?.pathname;

export async function portalTabs() {
  const tabs = await chrome.tabs.query({url: MATCH});
  return tabs.filter(tab => portalURL(tab.url))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
}

// Chrome serializes this function into the portal's isolated script world.
export function inspectPage(origin, allowedPath, action, data) {
  if (location.origin !== origin || location.pathname !== allowedPath) {
    return {state: 'wrong-page'};
  }

  const visCache = new WeakMap();
  function visible(node) {
    if (!node) return false;
    const cached = visCache.get(node);
    if (cached !== undefined) return cached;
    const ok = !node.disabled &&
      !node.matches(':disabled, [aria-disabled="true"]') &&
      node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === 'visible';
    visCache.set(node, ok);
    return ok;
  }

  function target(selector) {
    if (!selector) return null;
    try {
      const found = document.querySelectorAll(selector);
      let match = null;
      for (let i = 0; i < found.length; i += 1) {
        if (visible(found[i])) {
          if (match) return null;
          match = found[i];
        }
      }
      return match;
    } catch {
      return null;
    }
  }

  const userSelector = 'input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=number]';
  const passwordSelector = 'input[type=password]';
  const buttonSelector = 'button,input[type=submit],input[type=button],a,[role=button]';

  if (action === 'capture') {
    function selectorFor(node) {
      if (node.id) {
        const selector = '#' + CSS.escape(node.id);
        if (document.getElementById(node.id) === node && target(selector) === node) return selector;
      }
      const nameAttr = node.getAttribute('name');
      if (nameAttr) {
        const selector = node.localName + '[name="' + CSS.escape(nameAttr) + '"]';
        if (target(selector) === node) return selector;
      }
      const segments = [];
      let current = node;
      while (current && current !== document.body) {
        const siblings = current.parentElement.children;
        let idx = 0;
        for (let i = 0; i < siblings.length; i += 1) {
          if (siblings[i].localName === current.localName) {
            idx += 1;
            if (siblings[i] === current) break;
          }
        }
        segments.unshift(current.localName + ':nth-of-type(' + idx + ')');
        current = current.parentElement;
      }
      return 'body > ' + segments.join(' > ');
    }

    function describe(node) {
      const rawLabel = node.getAttribute('aria-label') || node.labels?.[0]?.textContent ||
        node.getAttribute('placeholder') || node.textContent ||
        (node.matches('input[type=submit],input[type=button]') ? node.value : '') ||
        node.name || node.id || node.localName;
      return {label: rawLabel.trim().replace(/\s+/g, ' ').slice(0, 64), selector: selectorFor(node)};
    }

    const items = selector => {
      const nodes = document.querySelectorAll(selector);
      const out = [];
      for (let i = 0; i < nodes.length && out.length < 50; i += 1) {
        if (visible(nodes[i])) out.push(describe(nodes[i]));
      }
      return out;
    };
    return {
      url: location.href,
      users: items(userSelector),
      passwords: items(passwordSelector),
      buttons: items(buttonSelector),
    };
  }

  const {login, online, credentials} = data;
  const logout = location.pathname === online?.path ? target(online.button) : null;
  const user = location.pathname === login.path ? target(login.user) : null;
  const password = location.pathname === login.path ? target(login.password) : null;
  const submit = location.pathname === login.path ? target(login.button) : null;
  const canLogIn = user?.matches(userSelector) && !user.readOnly &&
    password?.matches(passwordSelector) && !password.readOnly &&
    submit?.matches(buttonSelector);
  const canLogOut = logout?.matches(buttonSelector);

  if (action === 'probe') {
    return {state: canLogOut ? 'online' : canLogIn ? 'login' : 'unknown'};
  }
  if (action === 'logout' && canLogOut) {
    setTimeout(() => { if (logout.isConnected) logout.click(); }, 0);
    return {state: 'clicked'};
  }
  if (action === 'login' && canLogIn && !canLogOut) {
    const form = submit.form ?? password.form;
    const formAction = submit.getAttribute('formaction') || form?.getAttribute('action');
    if (formAction && new URL(formAction, location.href).origin !== origin) {
      return {state: 'external-form'};
    }

    function fill(input, value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      input.dispatchEvent(new Event('change', {bubbles: true}));
    }

    fill(user, credentials.user);
    fill(password, credentials.password);
    if (user.value !== credentials.user || password.value !== credentials.password || !visible(submit)) {
      return {state: 'form-changed'};
    }

    setTimeout(() => { if (submit.isConnected && visible(submit)) submit.click(); }, 0);
    return {state: 'clicked'};
  }
  return {state: 'unknown'};
}

async function run(tab, action, data) {
  const pagePath = path(tab.url);
  if (!pagePath || (tab.pendingUrl && !portalURL(tab.pendingUrl))) return {state: 'wrong-page'};
  const result = await chrome.scripting.executeScript({
    target: {tabId: tab.id},
    func: inspectPage,
    args: [ORIGIN, pagePath, action, data ?? null],
  });
  return result[0]?.result ?? {state: 'unknown'};
}

export async function capturePortal(tabId) {
  const tab = (await portalTabs()).find(item => item.id === tabId);
  if (!tab) throw new Error('请先在浏览器标签页中打开校园网门户。');
  const capture = await run(tab, 'capture');
  if (!capture.url) throw new Error('页面仍在跳转，请等页面加载后再读取。');
  return capture;
}

function bounded(operation, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('门户暂时没有响应，请检查是否有确认弹窗。')), ms);
    operation.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

export function waitFor(tabId, config, expected, ms) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + ms;
    let settled = false;
    let probing = false;
    let rerunRequested = false;
    let pollTimer = null;
    let fallbackAttempts = 0;

    const cleanup = () => {
      clearTimeout(deadlineTimer);
      clearTimeout(pollTimer);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
    };

    const finishResolve = value => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const deadlineTimer = setTimeout(() => finishResolve(null), ms);

    const scheduleProbe = (delayMs = 0) => {
      if (settled) return;
      clearTimeout(pollTimer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        finishResolve(null);
        return;
      }
      if (delayMs <= 0) {
        void attemptProbe();
      } else {
        pollTimer = setTimeout(() => { void attemptProbe(); }, Math.min(delayMs, remaining));
      }
    };

    async function attemptProbe() {
      if (settled) return;
      if (probing) {
        rerunRequested = true;
        return;
      }
      probing = true;
      rerunRequested = false;
      try {
        const tab = await chrome.tabs.get(tabId);
        if (settled) return;
        if ((tab.pendingUrl && !portalURL(tab.pendingUrl)) || (tab.url && !portalURL(tab.url))) {
          if (tab.status === 'complete') {
            finishReject(new Error('门户跳到了其他地址，请查看标签页。'));
            return;
          }
        } else if (tab.status === 'complete') {
          const state = await bounded(run(tab, 'probe', config), 1200).catch(() => ({state: 'unknown'}));
          if (settled) return;
          if (expected.includes(state.state)) {
            finishResolve({state: state.state, tab});
            return;
          }
          fallbackAttempts += 1;
          scheduleProbe(fallbackAttempts <= 3 ? 250 : 450);
          return;
        }
      } catch (error) {
        finishReject(error);
        return;
      } finally {
        probing = false;
        if (!settled && rerunRequested) {
          rerunRequested = false;
          scheduleProbe(0);
        }
      }
    }

    function onUpdated(updatedId, changeInfo) {
      if (settled || updatedId !== tabId) return;
      if (changeInfo?.status === 'complete' || changeInfo?.url !== undefined) {
        fallbackAttempts = 0;
        scheduleProbe(0);
      }
    }

    function onRemoved(removedId) {
      if (settled || removedId !== tabId) return;
      finishReject(new Error('门户标签页已关闭。'));
    }

    chrome.tabs.onUpdated?.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);
    scheduleProbe(0);
  });
}

export async function switchAccount(config, credentials, progress) {
  const login = config.login;
  const online = config.online;
  const allowed = {login: {...login, path: path(login.url)}, online: {...online, path: path(online.url)}};
  const tabs = await portalTabs();
  const onlineTab = tabs.find(tab => path(tab.url) === allowed.online.path);
  const loginURL = tabs.find(tab => path(tab.url) === allowed.login.path)?.url ?? login.url;

  await progress('正在查看门户…');
  const tab = onlineTab ?? await chrome.tabs.create({url: online.url, active: true});
  const tabId = tab.id;
  await chrome.tabs.update(tabId, {active: true});

  try {
    let page = await waitFor(tabId, allowed, ['online', 'login'], 5000);
    if (page?.state === 'online') {
      await progress('正在退出当前账号…');
      const result = await bounded(run(page.tab, 'logout', allowed), 2000);
      if (result.state !== 'clicked') throw new Error('退出按钮已变化，请重新读取在线页。');
      // Keep the real page in front so native confirmation dialogs can be handled there.
      page = await waitFor(tabId, allowed, ['login'], 5500);
      if (!page) {
        const after = await chrome.tabs.get(tabId);
        if (after.status !== 'complete' || !portalURL(after.url)) {
          throw new Error('退出后未找到登录页，请查看门户标签页。');
        }
        const state = await bounded(run(after, 'probe', allowed), 1200);
        if (state.state === 'online') throw new Error('门户仍显示在线。请在门户确认退出后再切换。');
      }
    }

    if (!page) {
      await chrome.tabs.update(tabId, {url: loginURL});
      page = await waitFor(tabId, allowed, ['login', 'online'], 8000);
    }
    if (page?.state === 'online') throw new Error('门户仍显示在线，请先查看退出状态。');
    if (!page) throw new Error('未找到登录表单。请打开 Wi‑Fi 刚重定向的页面并重新读取登录页。');

    await progress('正在提交所选账号…');
    const result = await bounded(run(page.tab, 'login', {...allowed, credentials}), 2000);
    if (result.state === 'external-form') throw new Error('表单提交到另一个站点，请在门户手动登录。');
    if (result.state !== 'clicked') throw new Error('登录表单已变化，请在门户查看。');

    // A page that still shows the login form may contain the portal's own error or verification.
    const verified = await waitFor(tabId, allowed, ['online'], 8000);
    if (!verified) throw new Error('门户未显示在线，请在标签页查看登录结果或完成验证。');
    return '门户显示在线，可在标签页核对账号。';
  } catch (error) {
    if (/No tab with id/.test(error.message)) throw new Error('门户标签页已关闭。');
    throw error;
  }
}
