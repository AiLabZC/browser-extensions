import {byId, send, feedback, row} from './ui.js';

const status = byId('vault-feedback');
const tabs = byId('tabs');
const dialog = byId('delete-dialog');
const captured = {};
let accountToDelete;
let lastState = null;
let lastAccountsSig = '';
let refreshPromise = null;
let refreshQueued = false;

function describePath(value) {
  return new URL(value).pathname;
}

async function refreshTabs() {
  const previous = tabs.value;
  const found = await send('tabs');
  tabs.replaceChildren();
  for (const tab of found) {
    const label = tab.title?.trim();
    const path = describePath(tab.url);
    tabs.add(new Option(label && label !== tab.url ? label + ' (' + path + ')' : path, tab.id));
  }
  if (!found.length) tabs.add(new Option('未找到门户标签页', ''));
  else if (found.some(tab => String(tab.id) === previous)) tabs.value = previous;
  tabs.disabled = found.length === 0;
  for (const button of document.querySelectorAll('.capture')) button.disabled = !found.length;
}

function renderConfig(config) {
  for (const kind of ['login', 'online']) {
    const form = byId(kind);
    const badge = byId(kind + '-indicator');
    const value = config[kind];
    badge.textContent = value ? '已设置' : '待设置';
    badge.dataset.ready = String(!!value);
    const path = form.querySelector('.saved-path');
    if (!captured[kind]) path.textContent = value ? describePath(value.url) : '从标签页读取';
  }
}

function choices(select, items, preferred, match) {
  select.replaceChildren(new Option('请选择', ''));
  for (const entry of items) {
    select.add(new Option(entry.label + ' (' + entry.selector + ')', entry.selector));
  }
  const guessed = match ? items.filter(item => match.test(item.label)) : [];
  if (items.some(item => item.selector === preferred)) select.value = preferred;
  else if (guessed.length === 1) select.value = guessed[0].selector;
  else if (items.length === 1) select.value = items[0].selector;
}

function renderVault(data) {
  byId('unlock').hidden = !!data.accounts;
  byId('vault').hidden = !data.accounts;
  byId('lock').hidden = !data.accounts;
  byId('vault-help').textContent = data.hasVault ? '解锁后可添加或移除账号。' : '设置至少 10 个字符的口令。账号加密保存在当前浏览器。';
  byId('unlock-submit').textContent = data.hasVault ? '解锁' : '创建保险库';
  byId('phrase').autocomplete = data.hasVault ? 'current-password' : 'new-password';

  const accounts = data.accounts ?? [];
  const sig = data.accounts ? accounts.map(a => `${a.id}\0${a.name}\0${a.hint}`).join('\u0001') : 'locked';
  if (sig === lastAccountsSig) return;
  lastAccountsSig = sig;

  const list = byId('account-list');
  const frag = document.createDocumentFragment();
  for (const account of accounts) {
    const {item, button} = row(account, '移除', () => {
      accountToDelete = account.id;
      byId('delete-name').textContent = account.name;
      dialog.returnValue = '';
      dialog.showModal();
    });
    button.className = 'text-button';
    frag.append(item);
  }
  list.replaceChildren(frag);
}

async function runRefresh() {
  const data = await send('state');
  lastState = data;
  renderConfig(data.config);
  renderVault(data);
  return data;
}

function refresh() {
  if (refreshPromise) {
    refreshQueued = true;
    return refreshPromise;
  }
  refreshPromise = runRefresh().finally(() => {
    refreshPromise = null;
    if (refreshQueued) {
      refreshQueued = false;
      refresh().catch(showError);
    }
  });
  return refreshPromise;
}

function showError(error) {
  feedback(status, error.message, 'error');
}

for (const kind of ['login', 'online']) {
  const form = byId(kind);
  const capture = form.querySelector('.capture');
  const notice = form.querySelector('.feedback');
  capture.addEventListener('click', async () => {
    capture.disabled = true;
    try {
      const [page, data] = await Promise.all([
        send('capture', {tabId: Number(tabs.value)}),
        lastState ? Promise.resolve(lastState) : refresh(),
      ]);
      if (kind === 'login' && (!page.users.length || !page.passwords.length || !page.buttons.length)) {
        throw new Error('当前页没有可用的登录表单。请读取 Wi‑Fi 跳转出的登录页。');
      }
      if (kind === 'online' && !page.buttons.length) {
        throw new Error('当前页没有可用的按钮。请读取登录后能看到退出按钮的页面。');
      }
      captured[kind] = page.url;
      form.querySelector('.saved-path').textContent = describePath(page.url);
      const prior = data.config[kind];
      if (kind === 'login') {
        choices(form.elements.user, page.users, prior?.user, /账号|账户|用户名|学号|userid|user\s*name/i);
        choices(form.elements.password, page.passwords, prior?.password, /密码|password|passwd/i);
      }
      choices(form.elements.button, page.buttons, prior?.button,
        kind === 'login' ? /^(登录|登 录|认证|上网|login|sign in)$/i : /退出|注销|下线|log\s*out|sign out/i);
      form.querySelector('.mapping').hidden = false;
      feedback(notice, '');
    } catch (error) {
      feedback(notice, error.message, 'error');
    } finally {
      capture.disabled = tabs.disabled;
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const submit = form.querySelector('button[type=submit], .mapping .primary');
    submit.disabled = true;
    try {
      await send('saveConfig', {settings: {kind, url: captured[kind], ...values}});
      delete captured[kind];
      form.querySelector('.mapping').hidden = true;
      await refresh();
      feedback(notice, '已保存。', 'done');
    } catch (error) {
      feedback(notice, error.message, 'error');
    } finally {
      submit.disabled = false;
    }
  });
}

byId('refresh').addEventListener('click', () => refreshTabs().catch(showError));
byId('portal').addEventListener('click', () => send('openPortal').catch(showError));
byId('lock').addEventListener('click', () => send('lock').then(refresh).then(() => feedback(status, '已锁定。')).catch(showError));
byId('unlock').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = byId('unlock-submit');
  submit.disabled = true;
  try {
    await send('unlock', {passphrase: byId('phrase').value});
    byId('phrase').value = '';
    feedback(status, '');
    await refresh();
  } catch (error) {
    showError(error);
  } finally {
    submit.disabled = false;
  }
});
byId('new-account').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    await send('saveAccount', {account: Object.fromEntries(new FormData(form))});
    form.reset();
    await refresh();
    feedback(status, '已保存账号。', 'done');
  } catch (error) {
    showError(error);
  } finally {
    submit.disabled = false;
  }
});
dialog.addEventListener('close', () => {
  if (dialog.returnValue === 'remove') {
    send('deleteAccount', {id: accountToDelete}).then(refresh)
      .then(() => feedback(status, '已移除账号。', 'done')).catch(showError);
  }
  accountToDelete = undefined;
});
window.addEventListener('focus', () => refreshTabs().catch(showError));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' || 'material' in changes) refresh().catch(showError);
});
Promise.all([refresh(), refreshTabs()]).catch(showError);
