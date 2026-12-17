export const byId = id => document.getElementById(id);

export async function send(type, fields = {}) {
  const result = await chrome.runtime.sendMessage({type, ...fields});
  if (!result?.ok) throw new Error(result?.error ?? '扩展暂时没有响应，请重新打开。');
  return result.data;
}

export function feedback(element, message, kind = '') {
  element.textContent = message ?? '';
  element.dataset.kind = kind;
  element.hidden = !message;
}

export function row(account, action, handler) {
  const item = document.createElement('li');
  const details = document.createElement('div');
  const name = document.createElement('span');
  name.className = 'account-name';
  name.textContent = account.name;
  const hint = document.createElement('span');
  hint.className = 'account-hint';
  hint.textContent = account.hint;
  details.append(name, hint);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = action;
  button.setAttribute('aria-label', action + ' ' + account.name);
  button.addEventListener('click', handler);
  item.append(details, button);
  return {item, button};
}
