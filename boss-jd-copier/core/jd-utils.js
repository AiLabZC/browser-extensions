(function (root) {
  "use strict";

  const DEFAULT_AI_PROMPT =
    "请结合以下职位 JD，帮我提炼核心岗位要求与隐含考察点，并给出简历针对性优化与面试准备建议：";

  const DEFAULT_SETTINGS = Object.freeze({
    format: "markdown", // "markdown" | "plain" | "desc_only" | "ai_prompt"
    includeMeta: true,
    includeTags: true,
    includeBossAndAddress: true,
    includeCompanyIntro: false,
    includeUrl: true,
    unlockSelect: true,
    aiPromptPrefix: DEFAULT_AI_PROMPT,
  });

  const FORMAT_LABELS = Object.freeze({
    markdown: "Markdown",
    plain: "纯文本",
    desc_only: "仅职位描述",
    ai_prompt: "AI 简历匹配",
  });

  /**
   * Decode BOSS直聘 custom font PUA digits (kanzhun-mix / kanzhun-Regular):
   * U+E031..U+E03A -> '0'..'9'
   */
  function decodeBossSalary(raw) {
    if (!raw || typeof raw !== "string") return "";
    let out = "";
    for (const ch of raw) {
      const cp = ch.codePointAt(0);
      if (cp >= 0xe031 && cp <= 0xe03a) {
        out += String.fromCharCode(48 + (cp - 0xe031));
      } else {
        out += ch;
      }
    }
    return out
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\s+/g, " ")
      .replace(/\s*·\s*/g, "·")
      .trim();
  }

  /**
   * Convert Kangxi Radicals (U+2F00..U+2FD5) and CJK Radicals Supplement (U+2E80..U+2EFF)
   * into standard CJK characters without altering Chinese fullwidth punctuation.
   */
  function normalizeKangxiRadicals(text) {
    if (!text || typeof text !== "string") return "";
    return text.replace(/[\u2E80-\u2EFF\u2F00-\u2FD5]/g, (ch) => ch.normalize("NFKC"));
  }

  /**
   * Clean extracted JD body text: normalize radicals, strip zero-width chars,
   * normalize line breaks and collapse excessive blank lines.
   */
  function cleanJdText(raw) {
    if (!raw || typeof raw !== "string") return "";
    const normalized = normalizeKangxiRadicals(raw)
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
      .replace(/\u00A0/g, " ")
      .replace(/\r\n?/g, "\n");

    const lines = normalized.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));
    const result = [];
    let emptyStreak = 0;

    for (const line of lines) {
      if (line.trim() === "") {
        emptyStreak += 1;
        if (result.length > 0 && emptyStreak <= 1) {
          result.push("");
        }
      } else {
        emptyStreak = 0;
        result.push(line);
      }
    }

    while (result.length > 0 && result[result.length - 1] === "") {
      result.pop();
    }

    return result.join("\n").trim();
  }

  /**
   * Strip noisy tracking query params from BOSS直聘 job_detail URLs.
   */
  function cleanJobUrl(rawUrl, origin = "https://www.zhipin.com") {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed, origin);
      if (/\/job_detail\/[^/]+\.html$/i.test(parsed.pathname)) {
        return `${parsed.origin}${parsed.pathname}`;
      }
      return parsed.href;
    } catch {
      return trimmed;
    }
  }

  /**
   * Parse `.boss-info-attr` text such as:
   * "尔维斯贸易 · 行政主管" or "福州昕融升信息咨询\n·\n人事HRBP"
   */
  function parseBossAttr(rawAttr) {
    if (!rawAttr || typeof rawAttr !== "string") {
      return { company: "", bossTitle: "" };
    }
    const compact = normalizeKangxiRadicals(rawAttr)
      .replace(/\s*\n\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const parts = compact
      .split(/\s*[·•|｜]\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      return {
        company: parts[0],
        bossTitle: parts.slice(1).join(" · "),
      };
    }
    return { company: parts[0] || "", bossTitle: "" };
  }

  /**
   * Parse `.job-boss-info .name` text such as "林女士\n在线" or "李佳文\n刚刚活跃"
   */
  function parseBossName(rawName) {
    if (!rawName || typeof rawName !== "string") {
      return { bossName: "", bossActive: "" };
    }
    const lines = normalizeKangxiRadicals(rawName)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return { bossName: "", bossActive: "" };
    if (lines.length === 1) {
      const m = lines[0].match(/^(.+?)\s+(在线|刚刚活跃|今日活跃|昨日活跃|3日内活跃|本周活跃|本月活跃|半年前活跃)$/);
      if (m) {
        return { bossName: m[1].trim(), bossActive: m[2].trim() };
      }
      return { bossName: lines[0], bossActive: "" };
    }
    return {
      bossName: lines[0],
      bossActive: lines.slice(1).join(" "),
    };
  }

  function dedupeList(items) {
    if (!Array.isArray(items)) return [];
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const cleaned = cleanJdText(String(item || "")).replace(/\n+/g, " ").trim();
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        out.push(cleaned);
      }
    }
    return out;
  }

  function normalizeJobData(rawJob) {
    const job = rawJob || {};
    return {
      title: cleanJdText(job.title || "").replace(/\n+/g, " "),
      salary: decodeBossSalary(job.salary || ""),
      city: cleanJdText(job.city || "").replace(/\n+/g, " "),
      experience: cleanJdText(job.experience || "").replace(/\n+/g, " "),
      degree: cleanJdText(job.degree || "").replace(/\n+/g, " "),
      company: cleanJdText(job.company || "").replace(/\n+/g, " "),
      companyMeta: dedupeList(job.companyMeta || []),
      bossName: cleanJdText(job.bossName || "").replace(/\n+/g, " "),
      bossTitle: cleanJdText(job.bossTitle || "").replace(/\n+/g, " "),
      bossActive: cleanJdText(job.bossActive || "").replace(/\n+/g, " "),
      address: cleanJdText(job.address || "").replace(/\n+/g, " "),
      keywords: dedupeList(job.keywords || []),
      welfare: dedupeList(job.welfare || []),
      description: cleanJdText(job.description || ""),
      companyIntro: cleanJdText(job.companyIntro || ""),
      url: cleanJobUrl(job.url || ""),
    };
  }

  function mergeSettings(partial) {
    const merged = { ...DEFAULT_SETTINGS, ...(partial || {}) };
    if (!FORMAT_LABELS[merged.format]) {
      merged.format = DEFAULT_SETTINGS.format;
    }
    if (typeof merged.aiPromptPrefix !== "string" || !merged.aiPromptPrefix.trim()) {
      merged.aiPromptPrefix = DEFAULT_AI_PROMPT;
    }
    return merged;
  }

  function formatBossLine(job) {
    const details = [job.bossTitle, job.bossActive].filter(Boolean).join(" · ");
    if (job.bossName && details) return `${job.bossName}（${details}）`;
    return job.bossName || details || "";
  }

  function formatCompanyLine(job) {
    const meta = job.companyMeta.join(" · ");
    if (job.company && meta) return `${job.company}（${meta}）`;
    return job.company || meta || "";
  }

  function formatJd(rawJob, rawSettings) {
    const job = normalizeJobData(rawJob);
    const settings = mergeSettings(rawSettings);

    if (settings.format === "desc_only") {
      return job.description || job.title || "";
    }

    if (settings.format === "ai_prompt") {
      const body = formatJd(job, { ...settings, format: "markdown" });
      const prefix = settings.aiPromptPrefix.trim();
      return body ? `${prefix}\n\n${body}` : prefix;
    }

    const reqLine = [job.city, job.experience, job.degree].filter(Boolean).join(" · ");
    const companyLine = formatCompanyLine(job);
    const bossLine = formatBossLine(job);

    if (settings.format === "plain") {
      const lines = [];
      if (settings.includeMeta) {
        if (job.title) lines.push(`职位：${job.title}`);
        if (job.salary) lines.push(`薪资：${job.salary}`);
        if (companyLine) lines.push(`公司：${companyLine}`);
        if (reqLine) lines.push(`要求：${reqLine}`);
      }
      if (settings.includeTags) {
        if (job.keywords.length > 0) lines.push(`标签：${job.keywords.join(" / ")}`);
        if (job.welfare.length > 0) lines.push(`福利：${job.welfare.join(" / ")}`);
      }
      if (settings.includeBossAndAddress) {
        if (job.address) lines.push(`地址：${job.address}`);
        if (bossLine) lines.push(`招聘者：${bossLine}`);
      }
      if (settings.includeUrl && job.url) {
        lines.push(`链接：${job.url}`);
      }

      const sections = [];
      if (lines.length > 0) sections.push(lines.join("\n"));
      if (job.description) {
        sections.push(`【职位描述】\n${job.description}`);
      }
      if (settings.includeCompanyIntro && job.companyIntro) {
        sections.push(`【公司介绍】\n${job.companyIntro}`);
      }
      return sections.join("\n\n").trim();
    }

    // Default: markdown
    const headingTitle = job.title
      ? job.salary && settings.includeMeta
        ? `# ${job.title}（${job.salary}）`
        : `# ${job.title}`
      : "";

    const metaBullets = [];
    if (settings.includeMeta) {
      if (companyLine) metaBullets.push(`- **公司**：${companyLine}`);
      if (reqLine) metaBullets.push(`- **基本要求**：${reqLine}`);
      if (!job.title && job.salary) metaBullets.push(`- **薪资**：${job.salary}`);
    }
    if (settings.includeTags) {
      if (job.keywords.length > 0) {
        metaBullets.push(`- **岗位标签**：${job.keywords.join(" / ")}`);
      }
      if (job.welfare.length > 0) {
        metaBullets.push(`- **福利待遇**：${job.welfare.join(" / ")}`);
      }
    }
    if (settings.includeBossAndAddress) {
      if (job.address) metaBullets.push(`- **工作地址**：${job.address}`);
      if (bossLine) metaBullets.push(`- **招聘者**：${bossLine}`);
    }
    if (settings.includeUrl && job.url) {
      metaBullets.push(`- **职位链接**：${job.url}`);
    }

    const blocks = [];
    if (headingTitle) blocks.push(headingTitle);
    if (metaBullets.length > 0) blocks.push(metaBullets.join("\n"));
    if (job.description) {
      blocks.push(`## 职位描述\n\n${job.description}`);
    }
    if (settings.includeCompanyIntro && job.companyIntro) {
      blocks.push(`## 公司介绍\n\n${job.companyIntro}`);
    }
    return blocks.join("\n\n").trim();
  }

  /**
   * Build a stable key for history deduplication.
   */
  function getJobKey(rawJob) {
    const job = normalizeJobData(rawJob);
    if (job.url && /\/job_detail\/[^/]+\.html$/i.test(job.url)) {
      return job.url;
    }
    return `${job.title}::${job.company}::${job.salary}`;
  }

  /**
   * Insert a copied job into recent history (deduplicated, newest first).
   */
  function mergeHistory(existingHistory, rawJob, format, maxItems = 15, now = Date.now()) {
    const job = normalizeJobData(rawJob);
    const key = getJobKey(job);
    const list = Array.isArray(existingHistory) ? existingHistory : [];
    const entry = {
      key,
      copiedAt: now,
      format: FORMAT_LABELS[format] ? format : DEFAULT_SETTINGS.format,
      job,
    };
    const filtered = list.filter((item) => item && item.key !== key);
    return [entry, ...filtered].slice(0, maxItems);
  }

  const api = {
    DEFAULT_AI_PROMPT,
    DEFAULT_SETTINGS,
    FORMAT_LABELS,
    decodeBossSalary,
    normalizeKangxiRadicals,
    cleanJdText,
    cleanJobUrl,
    parseBossAttr,
    parseBossName,
    normalizeJobData,
    mergeSettings,
    formatJd,
    getJobKey,
    mergeHistory,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.BossJdUtils = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
