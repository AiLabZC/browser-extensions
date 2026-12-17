(function () {
  "use strict";

  const Utils = globalThis.BossJdUtils;
  if (!Utils) return;

  const SETTINGS_KEY = "bjdSettings";
  const HISTORY_KEY = "bjdHistory";

  let currentSettings = Utils.mergeSettings(Utils.DEFAULT_SETTINGS);
  let toastTimer = null;
  let injectTimer = null;

  const COPY_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const CHECK_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  const CARET_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';

  /**
   * Extract visible text from an element while filtering out BOSS直聘's
   * hidden anti-scraping watermark spans and inline <style> nodes.
   */
  function extractCleanDomText(rootEl) {
    if (!rootEl) return "";

    const BLOCK_TAGS = new Set([
      "P",
      "DIV",
      "LI",
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "SECTION",
      "ARTICLE",
      "TR",
    ]);
    const SKIP_TAGS = new Set(["STYLE", "SCRIPT", "NOSCRIPT", "SVG", "TEMPLATE"]);

    function isHiddenElement(el) {
      if (SKIP_TAGS.has(el.tagName)) return true;
      const style = window.getComputedStyle(el);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden") return true;
      if (parseFloat(style.opacity) === 0) return true;
      if (parseFloat(style.fontSize) === 0) return true;
      if (style.overflow === "hidden") {
        const w = parseFloat(style.width);
        const h = parseFloat(style.height);
        if ((Number.isFinite(w) && w <= 1) || (Number.isFinite(h) && h <= 1)) {
          return true;
        }
      }
      return false;
    }

    const parts = [];

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue || "");
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const el = node;
      if (el !== rootEl && isHiddenElement(el)) return;

      if (el.tagName === "BR") {
        parts.push("\n");
        return;
      }

      const isBlock = el !== rootEl && BLOCK_TAGS.has(el.tagName);
      if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
        parts.push("\n");
      }

      for (const child of el.childNodes) {
        walk(child);
      }

      if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
        parts.push("\n");
      }
    }

    walk(rootEl);
    const walked = Utils.cleanJdText(parts.join(""));
    if (walked) return walked;
    return Utils.cleanJdText(rootEl.innerText || "");
  }

  function readText(el) {
    return el ? (el.innerText || el.textContent || "").trim() : "";
  }

  /**
   * Extract JD from split-pane list view (.job-detail-box on /web/geek/jobs, recommend, etc.)
   */
  function extractFromSplitPane() {
    const box = document.querySelector(".job-detail-box");
    if (!box) return null;

    const title = readText(box.querySelector(".job-detail-header .job-name, .job-name"));
    const salary = readText(box.querySelector(".job-detail-header .job-salary, .job-salary"));
    const descEl = box.querySelector(".job-detail-body p.desc, .job-detail-body .desc");
    const description = extractCleanDomText(descEl);

    if (!title && !description) return null;

    const tagItems = [...box.querySelectorAll(".job-detail-header .tag-list li")]
      .map((li) => readText(li))
      .filter(Boolean);

    const city = tagItems[0] || "";
    const experience = tagItems[1] || "";
    const degree = tagItems[2] || "";

    const keywords = [
      ...box.querySelectorAll(
        ".job-detail-body .job-label-list li, .job-detail-body .job-keyword-list li"
      ),
    ]
      .map((li) => readText(li))
      .filter(Boolean);

    const bossRawName = readText(box.querySelector(".job-boss-info .name"));
    const bossRawAttr = readText(box.querySelector(".job-boss-info .boss-info-attr"));
    const { bossName, bossActive } = Utils.parseBossName(bossRawName);
    const { company, bossTitle } = Utils.parseBossAttr(bossRawAttr);

    const address = readText(box.querySelector(".job-address-desc, .location-address"));

    const moreHref = box.querySelector(".more-job-btn")?.getAttribute("href");
    const activeCardHref = document
      .querySelector(".card-area.is-active a[href*='job_detail'], .job-card-wrap.active a[href*='job_detail']")
      ?.getAttribute("href");
    const url = Utils.cleanJobUrl(moreHref || activeCardHref || window.location.href, window.location.origin);

    return Utils.normalizeJobData({
      title,
      salary,
      city,
      experience,
      degree,
      company,
      companyMeta: [],
      bossName,
      bossTitle,
      bossActive,
      address,
      keywords,
      welfare: [],
      description,
      companyIntro: "",
      url,
    });
  }

  /**
   * Extract JD from standalone job detail page (/job_detail/*.html)
   */
  function extractFromStandalone() {
    const banner = document.querySelector(".job-banner .info-primary, .info-primary");
    const detailSections = [...document.querySelectorAll(".job-detail-section")];

    let jdSection = detailSections.find((sec) =>
      /职位描述/.test(readText(sec.querySelector("h3, .job-sec-title")))
    );
    if (!jdSection) {
      jdSection = detailSections.find((sec) => sec.querySelector(".job-sec-text"));
    }

    const descEl = jdSection?.querySelector(".job-sec-text") || document.querySelector(".job-sec-text");
    const title = readText(banner?.querySelector(".name h1, h1"));
    const description = extractCleanDomText(descEl);

    if (!title && !description) return null;

    const salary = readText(banner?.querySelector(".salary"));
    const city = readText(banner?.querySelector(".text-city"));
    const experience = readText(banner?.querySelector(".text-experiece, .text-experience"));
    const degree = readText(banner?.querySelector(".text-degree"));

    const welfare = [...document.querySelectorAll(".job-banner .job-tags span")]
      .map((s) => readText(s))
      .filter(Boolean);

    const keywords = [...(jdSection || document).querySelectorAll(".job-keyword-list li")]
      .map((li) => readText(li))
      .filter(Boolean);

    const bossRawName = readText(document.querySelector(".job-boss-info .name"));
    const bossRawAttr = readText(document.querySelector(".job-boss-info .boss-info-attr"));
    const { bossName, bossActive } = Utils.parseBossName(bossRawName);
    const { company: attrCompany, bossTitle } = Utils.parseBossAttr(bossRawAttr);

    const siderCompany = document.querySelector(".sider-company");
    const siderName =
      siderCompany?.querySelector(".company-info a[title]")?.getAttribute("title") ||
      readText(siderCompany?.querySelector(".company-info"));
    const companyMeta = [...(siderCompany?.querySelectorAll("p") || [])]
      .map((p) => readText(p))
      .filter((t) => t && t !== "公司基本信息" && !/查看全部职位/.test(t) && t !== siderName);

    const introSection = detailSections.find((sec) =>
      /公司介绍/.test(readText(sec.querySelector("h3, .job-sec-title")))
    );
    const companyIntro = extractCleanDomText(introSection?.querySelector(".job-sec-text"));

    const address = readText(document.querySelector(".location-address, .job-address-desc"));
    const url = Utils.cleanJobUrl(window.location.href, window.location.origin);

    return Utils.normalizeJobData({
      title,
      salary,
      city,
      experience,
      degree,
      company: siderName || attrCompany,
      companyMeta,
      bossName,
      bossTitle,
      bossActive,
      address,
      keywords,
      welfare,
      description,
      companyIntro,
      url,
    });
  }

  function extractCurrentJd() {
    if (document.querySelector(".job-detail-box")) {
      const splitJob = extractFromSplitPane();
      if (splitJob) return { pageType: "split", job: splitJob };
    }
    if (
      /\/job_detail\//i.test(window.location.pathname) ||
      document.querySelector(".job-banner .info-primary")
    ) {
      const standaloneJob = extractFromStandalone();
      if (standaloneJob) return { pageType: "standalone", job: standaloneJob };
    }
    return null;
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below when tab is not focused or clipboard API blocked
      }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();

    let copied = false;
    try {
      copied = document.execCommand("copy");
    } finally {
      textarea.remove();
    }
    return copied;
  }

  function showToast(message, isError = false) {
    let toast = document.getElementById("bjd-toast-root");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "bjd-toast-root";
      toast.className = "bjd-toast";
      toast.innerHTML = '<span class="bjd-toast-dot"></span><span class="bjd-toast-text"></span>';
      document.body.appendChild(toast);
    }

    toast.classList.toggle("is-error", Boolean(isError));
    toast.querySelector(".bjd-toast-text").textContent = message;
    toast.classList.add("is-visible");

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove("is-visible");
    }, 2400);
  }

  async function recordHistory(job, format) {
    try {
      const data = await chrome.storage.local.get(HISTORY_KEY);
      const next = Utils.mergeHistory(data[HISTORY_KEY] || [], job, format, 15);
      await chrome.storage.local.set({ [HISTORY_KEY]: next });
    } catch {
      // Non-fatal if extension context was invalidated
    }
  }

  async function copyCurrentJd(overrideFormat, overrideSettings) {
    const extracted = extractCurrentJd();
    if (!extracted || !extracted.job) {
      showToast("当前页面未检测到职位 JD 内容", true);
      return { ok: false, error: "当前页面未检测到职位 JD 内容" };
    }

    const effectiveSettings = Utils.mergeSettings({
      ...currentSettings,
      ...(overrideSettings || {}),
      ...(overrideFormat ? { format: overrideFormat } : {}),
    });

    const formatted = Utils.formatJd(extracted.job, effectiveSettings);
    if (!formatted) {
      showToast("未提取到可复制的 JD 文本", true);
      return { ok: false, error: "未提取到可复制的 JD 文本" };
    }

    const ok = await writeClipboard(formatted);
    if (!ok) {
      showToast("写入剪贴板失败，请重试", true);
      return { ok: false, error: "写入剪贴板失败" };
    }

    await recordHistory(extracted.job, effectiveSettings.format);

    const formatName = Utils.FORMAT_LABELS[effectiveSettings.format] || "Markdown";
    const shortTitle =
      extracted.job.title.length > 18
        ? `${extracted.job.title.slice(0, 18)}…`
        : extracted.job.title || "职位 JD";
    showToast(`已复制「${shortTitle}」· ${formatName}（${formatted.length} 字）`);

    return {
      ok: true,
      text: formatted,
      job: extracted.job,
      format: effectiveSettings.format,
      pageType: extracted.pageType,
    };
  }

  function flashButtonCopied(groupEl, btnEl, originalHtml) {
    if (groupEl) groupEl.classList.add("is-copied");
    if (btnEl) {
      btnEl.classList.add("is-copied");
      btnEl.innerHTML = `${CHECK_ICON_SVG}<span>已复制</span>`;
    }
    setTimeout(() => {
      if (groupEl) groupEl.classList.remove("is-copied");
      if (btnEl) {
        btnEl.classList.remove("is-copied");
        btnEl.innerHTML = originalHtml;
      }
    }, 1500);
  }

  function updateDropdownDefaultState(groupEl) {
    const items = groupEl.querySelectorAll(".bjd-dropdown-item");
    items.forEach((item) => {
      item.classList.toggle("is-default", item.dataset.format === currentSettings.format);
    });
    const mainBtn = groupEl.querySelector(".bjd-copy-btn");
    if (mainBtn) {
      const label = Utils.FORMAT_LABELS[currentSettings.format] || "Markdown";
      mainBtn.title = `一键复制 JD（当前默认：${label}，快捷键 Alt+C）`;
    }
  }

  function buildCopyGroup(variant) {
    const group = document.createElement("div");
    group.className = `bjd-copy-group bjd-copy-group--${variant}`;
    group.dataset.bjdInjected = "1";

    const mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "bjd-copy-btn";
    const mainHtml = `${COPY_ICON_SVG}<span>复制 JD</span>`;
    mainBtn.innerHTML = mainHtml;

    const caretBtn = document.createElement("button");
    caretBtn.type = "button";
    caretBtn.className = "bjd-copy-caret";
    caretBtn.title = "选择复制格式";
    caretBtn.setAttribute("aria-label", "选择复制格式");
    caretBtn.innerHTML = CARET_ICON_SVG;

    const menu = document.createElement("div");
    menu.className = "bjd-dropdown";

    const formats = [
      { key: "markdown", label: "Markdown 格式" },
      { key: "plain", label: "纯文本格式" },
      { key: "desc_only", label: "仅职位描述" },
      { key: "ai_prompt", label: "AI 简历匹配" },
    ];

    for (const f of formats) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "bjd-dropdown-item";
      item.dataset.format = f.key;
      item.textContent = f.label;
      item.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        group.classList.remove("is-open");
        const res = await copyCurrentJd(f.key);
        if (res.ok) flashButtonCopied(group, mainBtn, mainHtml);
      });
      menu.appendChild(item);
    }

    mainBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      group.classList.remove("is-open");
      const res = await copyCurrentJd();
      if (res.ok) flashButtonCopied(group, mainBtn, mainHtml);
    });

    caretBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = !group.classList.contains("is-open");
      closeAllDropdowns();
      if (willOpen) {
        updateDropdownDefaultState(group);
        group.classList.add("is-open");
      }
    });

    group.append(mainBtn, caretBtn, menu);
    updateDropdownDefaultState(group);
    return group;
  }

  function buildInlineDescBtn() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bjd-inline-desc-btn";
    btn.dataset.bjdInjected = "1";
    const origHtml = `${COPY_ICON_SVG}<span>复制纯描述</span>`;
    btn.innerHTML = origHtml;
    btn.title = "仅复制清洗后的职位描述正文";

    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const res = await copyCurrentJd("desc_only");
      if (res.ok) flashButtonCopied(null, btn, origHtml);
    });
    return btn;
  }

  function closeAllDropdowns() {
    document.querySelectorAll(".bjd-copy-group.is-open").forEach((el) => {
      el.classList.remove("is-open");
    });
  }

  function injectButtons() {
    // 1. Split-pane layout (/web/geek/jobs, /web/geek/recommend, etc.)
    const splitBox = document.querySelector(".job-detail-box");
    if (splitBox) {
      const descHeading = splitBox.querySelector(".job-detail-body h3.title");
      if (descHeading && !descHeading.querySelector(".bjd-copy-group")) {
        descHeading.appendChild(buildCopyGroup("split"));
      }
      if (descHeading && !descHeading.querySelector(".bjd-inline-desc-btn")) {
        descHeading.appendChild(buildInlineDescBtn());
      }
    }

    // 2. Standalone job detail page (/job_detail/*.html)
    const standaloneOp = document.querySelector(".job-banner .job-op .btn-container");
    if (standaloneOp && !standaloneOp.querySelector(".bjd-copy-group")) {
      standaloneOp.insertBefore(buildCopyGroup("standalone"), standaloneOp.firstChild);
    }

    const detailSections = [...document.querySelectorAll(".job-detail-section")];
    const jdSection = detailSections.find((sec) =>
      /职位描述/.test(readText(sec.querySelector("h3, .job-sec-title")))
    );
    const jdHeading = jdSection?.querySelector("h3, .job-sec-title");
    if (jdHeading && !jdHeading.querySelector(".bjd-inline-desc-btn")) {
      jdHeading.appendChild(buildInlineDescBtn());
    }
  }

  function scheduleInject() {
    if (injectTimer) return;
    injectTimer = setTimeout(() => {
      injectTimer = null;
      injectButtons();
    }, 150);
  }

  function applyUnlockSelect() {
    document.documentElement.classList.toggle(
      "bjd-unlock-select",
      Boolean(currentSettings.unlockSelect)
    );
  }

  async function loadSettings() {
    try {
      const data = await chrome.storage.sync.get(SETTINGS_KEY);
      currentSettings = Utils.mergeSettings(data[SETTINGS_KEY]);
    } catch {
      currentSettings = Utils.mergeSettings(Utils.DEFAULT_SETTINGS);
    }
    applyUnlockSelect();
    document.querySelectorAll(".bjd-copy-group").forEach(updateDropdownDefaultState);
  }

  // Close dropdowns on outside click
  document.addEventListener("click", (e) => {
    if (!e.target.closest?.(".bjd-copy-group")) {
      closeAllDropdowns();
    }
  });

  // In-page keyboard shortcut: Alt+C (avoids normal Cmd+C / Ctrl+C and inputs)
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== "KeyC") return;
    const active = document.activeElement;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.isContentEditable)
    ) {
      return;
    }
    if (!extractCurrentJd()) return;
    e.preventDefault();
    copyCurrentJd();
  });

  // Listen to storage updates from popup
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync" && changes[SETTINGS_KEY]) {
      currentSettings = Utils.mergeSettings(changes[SETTINGS_KEY].newValue);
      applyUnlockSelect();
      document.querySelectorAll(".bjd-copy-group").forEach(updateDropdownDefaultState);
    }
  });

  // Message API for popup & background command
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "GET_CURRENT_JD") {
      const extracted = extractCurrentJd();
      sendResponse({
        ok: Boolean(extracted),
        job: extracted?.job || null,
        pageType: extracted?.pageType || null,
      });
      return false;
    }

    if (msg.type === "COPY_CURRENT_JD") {
      copyCurrentJd(msg.format, msg.settings).then(sendResponse);
      return true;
    }

    return false;
  });

  // Observe SPA route & job selection updates
  const observer = new MutationObserver(() => {
    scheduleInject();
  });

  loadSettings().then(() => {
    injectButtons();
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  });
})();
