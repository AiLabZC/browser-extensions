import {byId, send, feedback, row} from './ui.js';

const status = byId('feedback');
const showError = error => feedback(status, error.message, 'error');

let lastState = null;
let lastAccountSig = '';
const rowButtons = new Map();
let refreshPromise = null;
let refreshQueued = false;

function applyOperationOnly(operation) {
  if (!lastState) return;
  lastState.operation = operation;
  const working = operation?.phase === 'working' && Date.now() - operation.at < 45000;
  byId('lock').disabled = working;

  for (const [id, button] of rowButtons) {
    const selected = operation?.id === id;
    button.textContent = selected && working ? '切换中' : '切换';
    button.disabled = working;
    button.dataset.selected = String(selected && operation?.phase === 'done');
  }

  if (operation?.phase === 'working' && !working) {
    feedback(status, '上一次切换已中断，请先查看门户。', 'error');
  } else {
    feedback(status, operation?.text, operation?.phase);
  }
}

async function runRefresh() {
  const data = await send('state');
  lastState = data;
  const ready = !!(data.config.login && data.config.online && data.hasVault);
  byId('setup').hidden = ready;
  byId('unlock').hidden = !ready || !!data.accounts;
  byId('accounts').hidden = !ready || !data.accounts;
  byId('lock').hidden = !data.accounts;
  if (!ready) {
    lastAccountSig = '';
    rowButtons.clear();
    return;
  }

  const accounts = data.accounts ?? [];
  const sig = accounts.map(a => `${a.id}\0${a.name}\0${a.hint}`).join('\u0001');
  const list = byId('account-list');
  byId('no-accounts').hidden = !!accounts.length;

  if (sig !== lastAccountSig) {
    lastAccountSig = sig;
    rowButtons.clear();
    const frag = document.createDocumentFragment();
    for (const account of accounts) {
      const {item, button} = row(account, '切换', () => {
        for (const control of rowButtons.values()) control.disabled = true;
        feedback(status, '正在打开门户…');
        send('switch', {id: account.id}).then(() => {
          if (!lastState?.accounts) return refresh();
        }).catch(error => {
          for (const control of rowButtons.values()) control.disabled = false;
          showError(error);
        });
      });
      button.className = 'secondary';
      rowButtons.set(account.id, button);
      frag.append(item);
    }
    list.replaceChildren(frag);
  }

  applyOperationOnly(data.operation);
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

for (const id of ['start', 'manage']) {
  byId(id).addEventListener('click', () => chrome.runtime.openOptionsPage().catch(showError));
}
byId('portal').addEventListener('click', () => send('openPortal').catch(showError));
byId('lock').addEventListener('click', () => send('lock').then(refresh).catch(showError));
byId('unlock').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await send('unlock', {passphrase: byId('phrase').value});
    byId('phrase').value = '';
    await refresh();
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && 'operation' in changes && !('material' in changes) && lastState?.accounts) {
    applyOperationOnly(changes.operation.newValue);
    return;
  }
  refresh().catch(showError);
});
refresh().catch(showError);
