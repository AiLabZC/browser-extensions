import { createTabController } from './core/controller.js';

const controller = createTabController(chrome);

chrome.runtime.onInstalled.addListener(() => {
  controller.handleInstalled().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  controller.handleStartup().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  controller.handleAlarm(alarm).catch(() => {});
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  controller.handleTabActivated(activeInfo).catch(() => {});
});

chrome.tabs.onCreated.addListener((tab) => {
  controller.handleTabCreated(tab).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  controller.handleTabUpdated(tabId, changeInfo, tab).catch(() => {});
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  controller.handleTabAttached(tabId, attachInfo).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  controller.handleTabRemoved(tabId, removeInfo).catch(() => {});
});

chrome.tabGroups?.onUpdated?.addListener((group) => {
  controller.handleTabGroupUpdated(group).catch(() => {});
});

chrome.tabGroups?.onRemoved?.addListener((group) => {
  controller.handleTabGroupRemoved(group).catch(() => {});
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  controller.handleWindowFocusChanged(windowId).catch(() => {});
});

chrome.commands.onCommand.addListener((command) => {
  controller.handleCommand(command).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  controller
    .handleMessage(message)
    .then((result) => sendResponse(result))
    .catch((error) =>
      sendResponse({
        ok: false,
        error: error?.message || '操作失败，请重试。',
      })
    );
  return true;
});
