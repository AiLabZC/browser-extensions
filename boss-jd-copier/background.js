importScripts("core/jd-utils.js");

const SETTINGS_KEY = "bjdSettings";

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const existing = await chrome.storage.sync.get(SETTINGS_KEY);
    if (!existing[SETTINGS_KEY]) {
      await chrome.storage.sync.set({
        [SETTINGS_KEY]: globalThis.BossJdUtils.DEFAULT_SETTINGS,
      });
    }
  } catch (err) {
    console.warn("[boss-jd-copier] init settings failed:", err);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "copy-current-jd") return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !/https:\/\/(www\.)?zhipin\.com\//i.test(tab.url)) {
      return;
    }
    await chrome.tabs.sendMessage(tab.id, { type: "COPY_CURRENT_JD" });
  } catch {
    // Content script not ready on this tab
  }
});
