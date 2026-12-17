(function () {
  "use strict";

  const Utils = globalThis.BossJdUtils;
  const SETTINGS_KEY = "bjdSettings";
  const HISTORY_KEY = "bjdHistory";

  let settings = Utils.mergeSettings(Utils.DEFAULT_SETTINGS);
  let history = [];
  let activeTabId = null;
  let currentJob = null;
  let statusTimer = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  function showStatus(msg) {
    const bar = $("#status-bar");
    bar.textContent = msg;
    bar.classList.add("is-visible");
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      bar.classList.remove("is-visible");
    }, 2000);
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "刚刚";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  async function saveSettings(patch) {
    settings = Utils.mergeSettings({ ...settings, ...patch });
    await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
    renderSettings();
    renderCurrentJob();
  }

  async function writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }

  function renderFormatChips(containerSel, activeFormat) {
    $$(containerSel + " .format-chip").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.format === activeFormat);
    });
  }

  function renderSettings() {
    renderFormatChips("#quick-format-strip", settings.format);
    renderFormatChips("#settings-format-strip", settings.format);

    $("#opt-includeMeta").checked = Boolean(settings.includeMeta);
    $("#opt-includeTags").checked = Boolean(settings.includeTags);
    $("#opt-includeBossAndAddress").checked = Boolean(settings.includeBossAndAddress);
    $("#opt-includeCompanyIntro").checked = Boolean(settings.includeCompanyIntro);
    $("#opt-includeUrl").checked = Boolean(settings.includeUrl);
    $("#opt-unlockSelect").checked = Boolean(settings.unlockSelect);

    const promptInput = $("#opt-aiPromptPrefix");
    if (document.activeElement !== promptInput) {
      promptInput.value = settings.aiPromptPrefix;
    }
  }

  function renderCurrentJob() {
    const emptyEl = $("#current-empty");
    const contentEl = $("#current-content");

    if (!currentJob) {
      emptyEl.classList.remove("hidden");
      contentEl.classList.add("hidden");
      return;
    }

    emptyEl.classList.add("hidden");
    contentEl.classList.remove("hidden");

    $("#job-title").textContent = currentJob.title || "未命名职位";
    $("#job-salary").textContent = currentJob.salary || "";

    const metaParts = [
      currentJob.company,
      currentJob.city,
      currentJob.experience,
      currentJob.degree,
    ].filter(Boolean);
    $("#job-meta").textContent = metaParts.join(" · ");

    const formatted = Utils.formatJd(currentJob, settings);
    $("#preview-text").textContent = formatted;
    $("#preview-len").textContent = `${formatted.length} 字`;
  }

  function renderHistory() {
    $("#history-count").textContent = String(history.length);
    const listEl = $("#history-list");
    const emptyEl = $("#history-empty");
    listEl.innerHTML = "";

    if (history.length === 0) {
      emptyEl.classList.remove("hidden");
      return;
    }
    emptyEl.classList.add("hidden");

    for (const item of history) {
      const job = item.job || {};
      const li = document.createElement("li");
      li.className = "history-item";

      const top = document.createElement("div");
      top.className = "history-top";

      const title = document.createElement("div");
      title.className = "history-title";
      title.textContent = job.title || "未命名职位";

      const salary = document.createElement("span");
      salary.className = "salary-badge";
      salary.textContent = job.salary || "";

      top.append(title, salary);

      const meta = document.createElement("div");
      meta.className = "history-meta";
      meta.textContent = [job.company, job.city, job.experience, job.degree]
        .filter(Boolean)
        .join(" · ");

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const time = document.createElement("span");
      time.className = "history-time";
      time.textContent = formatRelativeTime(item.copiedAt);

      const btns = document.createElement("div");
      btns.className = "history-btns";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-btn primary";
      copyBtn.textContent = "复制";
      copyBtn.addEventListener("click", async () => {
        const formatted = Utils.formatJd(job, settings);
        const ok = await writeClipboard(formatted);
        if (ok) {
          history = Utils.mergeHistory(history, job, settings.format, 15);
          await chrome.storage.local.set({ [HISTORY_KEY]: history });
          renderHistory();
          showStatus(`已复制「${job.title || "职位"}」（${formatted.length} 字）`);
        }
      });

      btns.appendChild(copyBtn);

      if (job.url) {
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "mini-btn";
        openBtn.textContent = "原链接";
        openBtn.addEventListener("click", () => {
          chrome.tabs.create({ url: job.url });
        });
        btns.appendChild(openBtn);
      }

      actions.append(time, btns);
      li.append(top, meta, actions);
      listEl.appendChild(li);
    }
  }

  async function queryActiveTabJd() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || !/https:\/\/(www\.)?zhipin\.com\//i.test(tab.url)) {
        currentJob = null;
        renderCurrentJob();
        return;
      }
      activeTabId = tab.id;
      const res = await chrome.tabs.sendMessage(tab.id, { type: "GET_CURRENT_JD" });
      if (res?.ok && res.job) {
        currentJob = res.job;
      } else {
        currentJob = null;
        $("#empty-title").textContent = "当前 BOSS直聘页面暂无职位详情";
      }
    } catch {
      currentJob = null;
      $("#empty-title").textContent = "请刷新 BOSS直聘页面后重试";
    }
    renderCurrentJob();
  }

  function bindEvents() {
    // Tab switching
    $$(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        $$(".tab-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
        $$(".panel").forEach((p) =>
          p.classList.toggle("is-active", p.id === `panel-${target}`)
        );
      });
    });

    // Format chips (both Current tab and Settings tab)
    $$("#quick-format-strip .format-chip, #settings-format-strip .format-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        saveSettings({ format: btn.dataset.format });
      });
    });

    // Copy current JD button
    $("#btn-copy-now").addEventListener("click", async () => {
      if (!currentJob) return;
      const formatted = Utils.formatJd(currentJob, settings);
      const ok = await writeClipboard(formatted);
      if (ok) {
        history = Utils.mergeHistory(history, currentJob, settings.format, 15);
        await chrome.storage.local.set({ [HISTORY_KEY]: history });
        renderHistory();
        const label = Utils.FORMAT_LABELS[settings.format] || "Markdown";
        showStatus(`已复制（${label} · ${formatted.length} 字）`);
      } else if (activeTabId) {
        const res = await chrome.tabs.sendMessage(activeTabId, {
          type: "COPY_CURRENT_JD",
          format: settings.format,
          settings,
        });
        if (res?.ok) showStatus("已复制当前 JD");
      }
    });

    // Open BOSS直聘 shortcut
    $("#btn-open-boss").addEventListener("click", () => {
      chrome.tabs.create({ url: "https://www.zhipin.com/web/geek/jobs" });
    });

    // Settings checkboxes
    const checkboxes = [
      "includeMeta",
      "includeTags",
      "includeBossAndAddress",
      "includeCompanyIntro",
      "includeUrl",
      "unlockSelect",
    ];
    for (const key of checkboxes) {
      $(`#opt-${key}`).addEventListener("change", (e) => {
        saveSettings({ [key]: e.target.checked });
      });
    }

    // AI prompt prefix textarea
    let promptDebounce = null;
    $("#opt-aiPromptPrefix").addEventListener("input", (e) => {
      if (promptDebounce) clearTimeout(promptDebounce);
      const val = e.target.value;
      promptDebounce = setTimeout(() => {
        saveSettings({ aiPromptPrefix: val });
      }, 250);
    });

    $("#btn-reset-prompt").addEventListener("click", () => {
      $("#opt-aiPromptPrefix").value = Utils.DEFAULT_AI_PROMPT;
      saveSettings({ aiPromptPrefix: Utils.DEFAULT_AI_PROMPT });
      showStatus("已恢复默认 AI 提示词");
    });

    // Clear history
    $("#btn-clear-history").addEventListener("click", async () => {
      history = [];
      await chrome.storage.local.set({ [HISTORY_KEY]: [] });
      renderHistory();
      showStatus("已清空复制记录");
    });
  }

  async function init() {
    const [syncData, localData] = await Promise.all([
      chrome.storage.sync.get(SETTINGS_KEY),
      chrome.storage.local.get(HISTORY_KEY),
    ]);
    settings = Utils.mergeSettings(syncData[SETTINGS_KEY]);
    history = Array.isArray(localData[HISTORY_KEY]) ? localData[HISTORY_KEY] : [];

    bindEvents();
    renderSettings();
    renderHistory();
    await queryActiveTabJd();
  }

  init();
})();
