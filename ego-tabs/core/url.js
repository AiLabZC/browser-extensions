const SYSTEM_SCHEMES = [
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'devtools:',
  'view-source:',
];

const TRACKING_EXACT_PARAMS = new Set([
  'fbclid',
  'gclid',
  'spm',
  'vd_source',
  'ref_src',
]);

const SIMPLE_WHITELIST_RE = /^[a-z0-9.-]+$/;
const URL_CACHE_LIMIT = 512;
const urlCache = new Map();

function stripLeadingWww(hostname) {
  if (!hostname) return '';
  if (hostname.startsWith('www.') && hostname.length > 4 && hostname.slice(4).includes('.')) {
    return hostname.slice(4);
  }
  return hostname;
}

export function isSystemUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return true;
  const trimmed = rawUrl.trim().toLowerCase();
  if (!trimmed) return true;
  for (let i = 0; i < SYSTEM_SCHEMES.length; i += 1) {
    if (trimmed.startsWith(SYSTEM_SCHEMES[i])) return true;
  }
  return false;
}

export function parseTabUrl(rawUrl) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const cached = urlCache.get(url);
  if (cached) return cached;

  let result;
  if (!url) {
    result = {
      url: '',
      isSystem: true,
      hostname: '',
      strippedHost: '',
      domain: '未知页面',
      normalizedUrl: '',
      navKey: '',
    };
  } else {
    const lower = url.toLowerCase();
    let isSystem = false;
    for (let i = 0; i < SYSTEM_SCHEMES.length; i += 1) {
      if (lower.startsWith(SYSTEM_SCHEMES[i])) {
        isSystem = true;
        break;
      }
    }

    try {
      const parsed = new URL(url);
      const protocol = parsed.protocol.toLowerCase();
      const hostname = parsed.hostname.toLowerCase();
      const strippedHost = stripLeadingWww(hostname);
      const host = parsed.host.toLowerCase();
      const domain =
        protocol === 'file:'
          ? '本地文件'
          : strippedHost || protocol.replace(/:$/, '') || '未知页面';

      let query = '';
      if (parsed.search && parsed.search.length > 1) {
        const nextParams = new URLSearchParams();
        for (const [key, value] of parsed.searchParams.entries()) {
          const lowerKey = key.toLowerCase();
          if (lowerKey.startsWith('utm_') || TRACKING_EXACT_PARAMS.has(lowerKey)) {
            continue;
          }
          nextParams.append(key, value);
        }
        query = nextParams.toString();
      }

      const dedupePathname =
        parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
      const hash = parsed.hash && parsed.hash !== '#' ? parsed.hash : '';
      const hasOrigin = Boolean(parsed.origin && parsed.origin !== 'null');
      const dedupeBase = hasOrigin ? `${protocol}//${host}` : `${protocol}//`;
      const normalizedUrl = `${dedupeBase}${dedupePathname}${query ? `?${query}` : ''}${hash}`;
      const navBase = hasOrigin ? parsed.origin.toLowerCase() : `${protocol}//${host}`;
      const navKey = `${navBase}${parsed.pathname}`;

      result = {
        url,
        isSystem,
        hostname,
        strippedHost,
        domain,
        normalizedUrl,
        navKey,
      };
    } catch {
      result = {
        url,
        isSystem,
        hostname: '',
        strippedHost: '',
        domain: '未知页面',
        normalizedUrl: url,
        navKey: url,
      };
    }
  }

  if (urlCache.size >= URL_CACHE_LIMIT) {
    const oldestKey = urlCache.keys().next().value;
    urlCache.delete(oldestKey);
  }
  urlCache.set(url, result);
  return result;
}

export function extractHostname(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  return parseTabUrl(rawUrl).hostname;
}

export function getDisplayDomain(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '未知页面';
  return parseTabUrl(rawUrl).domain;
}

export function isNewTabUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const normalized = rawUrl.trim().toLowerCase().replace(/\/+$/, '');
  return (
    normalized === 'chrome://newtab' ||
    normalized === 'edge://newtab' ||
    normalized === 'about:newtab'
  );
}

export function isBlankNewTab(rawUrl) {
  if (typeof rawUrl !== 'string') return true;
  const normalized = rawUrl.trim().toLowerCase().replace(/\/+$/, '');
  return normalized === '' || normalized === 'about:blank' || isNewTabUrl(normalized);
}

export function normalizeUrlForDedupe(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  return parseTabUrl(rawUrl).normalizedUrl;
}

export function getNavigationKey(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  return parseTabUrl(rawUrl).navKey;
}

const CLUSTER_PALETTE = ['blue', 'cyan', 'green', 'purple', 'pink', 'orange', 'yellow', 'red'];

const SITE_CLUSTER_RULES = [
  // AI Assistants
  { hosts: ['chatgpt.com', 'chat.openai.com'], key: 'chatgpt.com', label: 'ChatGPT', color: 'green' },
  { hosts: ['gemini.google.com'], key: 'gemini.google.com', label: 'Gemini', color: 'blue' },
  { hosts: ['claude.ai'], key: 'claude.ai', label: 'Claude', color: 'orange' },
  { hosts: ['deepseek.com', 'chat.deepseek.com'], suffix: true, key: 'deepseek.com', label: 'DeepSeek', color: 'blue' },
  { hosts: ['perplexity.ai'], suffix: true, key: 'perplexity.ai', label: 'Perplexity', color: 'cyan' },
  { hosts: ['kimi.moonshot.cn', 'kimi.com'], suffix: true, key: 'kimi.com', label: 'Kimi', color: 'cyan' },
  { hosts: ['doubao.com'], suffix: true, key: 'doubao.com', label: '豆包', color: 'blue' },
  { hosts: ['poe.com'], suffix: true, key: 'poe.com', label: 'Poe', color: 'purple' },
  { hosts: ['aistudio.google.com'], key: 'aistudio.google.com', label: 'AI Studio', color: 'blue' },
  { hosts: ['notebooklm.google.com'], key: 'notebooklm.google.com', label: 'NotebookLM', color: 'cyan' },

  // Google Workspace (keep distinct from Google Search & Gemini)
  { hosts: ['mail.google.com'], key: 'mail.google.com', label: 'Gmail', color: 'red' },
  { hosts: ['docs.google.com'], key: 'docs.google.com', label: 'Google Docs', color: 'blue' },
  { hosts: ['drive.google.com'], key: 'drive.google.com', label: 'Drive', color: 'yellow' },
  { hosts: ['calendar.google.com'], key: 'calendar.google.com', label: 'Calendar', color: 'blue' },
  { hosts: ['meet.google.com'], key: 'meet.google.com', label: 'Meet', color: 'green' },
  { hosts: ['google.com', 'www.google.com'], key: 'google.com', label: 'Google', color: 'blue' },

  // Dev & Study
  { hosts: ['github.com'], suffix: true, key: 'github.com', label: 'GitHub', color: 'purple' },
  { hosts: ['gitlab.com'], suffix: true, key: 'gitlab.com', label: 'GitLab', color: 'orange' },
  { hosts: ['nowcoder.com'], suffix: true, key: 'nowcoder.com', label: '牛客网', color: 'cyan' },
  { hosts: ['leetcode.cn', 'leetcode.com'], suffix: true, key: 'leetcode', label: 'LeetCode', color: 'orange' },
  { hosts: ['juejin.cn'], suffix: true, key: 'juejin.cn', label: '掘金', color: 'blue' },
  { hosts: ['csdn.net'], suffix: true, key: 'csdn.net', label: 'CSDN', color: 'orange' },
  { hosts: ['stackoverflow.com'], suffix: true, key: 'stackoverflow.com', label: 'StackOverflow', color: 'orange' },
  { hosts: ['developer.mozilla.org'], key: 'developer.mozilla.org', label: 'MDN', color: 'blue' },
  { hosts: ['zhipin.com'], suffix: true, key: 'zhipin.com', label: 'BOSS直聘', color: 'cyan' },

  // Productivity & Docs
  { hosts: ['notion.so', 'notion.site'], suffix: true, key: 'notion.so', label: 'Notion', color: 'grey' },
  { hosts: ['figma.com'], suffix: true, key: 'figma.com', label: 'Figma', color: 'purple' },
  { hosts: ['feishu.cn'], suffix: true, key: 'feishu.cn', label: '飞书', color: 'cyan' },
  { hosts: ['yuque.com'], suffix: true, key: 'yuque.com', label: '语雀', color: 'green' },
  { hosts: ['docs.qq.com'], key: 'docs.qq.com', label: '腾讯文档', color: 'blue' },

  // Media & Community
  { hosts: ['music.youtube.com'], key: 'music.youtube.com', label: 'YT Music', color: 'red' },
  { hosts: ['youtube.com'], suffix: true, key: 'youtube.com', label: 'YouTube', color: 'red' },
  { hosts: ['bilibili.com'], suffix: true, key: 'bilibili.com', label: 'B站', color: 'pink' },
  { hosts: ['zhihu.com'], suffix: true, key: 'zhihu.com', label: '知乎', color: 'blue' },
  { hosts: ['xiaohongshu.com'], suffix: true, key: 'xiaohongshu.com', label: '小红书', color: 'red' },
  { hosts: ['x.com', 'twitter.com'], suffix: true, key: 'x.com', label: 'X', color: 'grey' },
  { hosts: ['reddit.com'], suffix: true, key: 'reddit.com', label: 'Reddit', color: 'orange' },
  { hosts: ['douban.com'], suffix: true, key: 'douban.com', label: '豆瓣', color: 'green' },
  { hosts: ['weibo.com'], suffix: true, key: 'weibo.com', label: '微博', color: 'red' },
  { hosts: ['baidu.com'], suffix: true, key: 'baidu.com', label: '百度', color: 'blue' },
  { hosts: ['taobao.com', 'tmall.com'], suffix: true, key: 'taobao.com', label: '淘宝', color: 'orange' },
  { hosts: ['jd.com'], suffix: true, key: 'jd.com', label: '京东', color: 'red' },
];

function hashClusterColor(key) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return CLUSTER_PALETTE[Math.abs(hash) % CLUSTER_PALETTE.length];
}

export function getClusterInfo(rawUrl) {
  const parsed = parseTabUrl(rawUrl);
  if (!parsed || parsed.isSystem || !parsed.url) return null;

  const host = parsed.hostname;
  const stripped = parsed.strippedHost;
  if (!host) {
    if (parsed.domain === '本地文件') {
      return { key: 'file:', label: '本地文件', color: 'grey' };
    }
    return null;
  }

  for (let i = 0; i < SITE_CLUSTER_RULES.length; i += 1) {
    const rule = SITE_CLUSTER_RULES[i];
    for (let j = 0; j < rule.hosts.length; j += 1) {
      const target = rule.hosts[j];
      const matched = rule.suffix
        ? host === target || host.endsWith(`.${target}`)
        : host === target || stripped === target;
      if (matched) {
        return { key: rule.key, label: rule.label, color: rule.color };
      }
    }
  }

  const key = stripped || host;
  const label = key.length > 18 ? `${key.slice(0, 17)}…` : key;
  return {
    key,
    label,
    color: hashClusterColor(key),
  };
}

export function normalizeWhitelistPattern(input) {
  if (typeof input !== 'string') return '';
  let candidate = input.trim().toLowerCase();
  if (!candidate) return '';

  if (
    SIMPLE_WHITELIST_RE.test(candidate) &&
    !candidate.startsWith('www.') &&
    !candidate.startsWith('.') &&
    !candidate.endsWith('.')
  ) {
    return candidate;
  }

  candidate = candidate.replace(/^\*\./, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    let host = parsed.hostname.toLowerCase().replace(/^\*\./, '').replace(/\.+$/, '');
    host = stripLeadingWww(host);
    if (!host || /\s/.test(host)) return '';
    return host;
  } catch {
    return '';
  }
}

export function isUrlWhitelisted(rawUrl, whitelist = [], preParsed = null) {
  if (!Array.isArray(whitelist) || whitelist.length === 0) return false;
  const info = preParsed || parseTabUrl(rawUrl);
  const rawHost = info.hostname;
  if (!rawHost) return false;
  const strippedHost = info.strippedHost ?? stripLeadingWww(rawHost);

  for (let i = 0; i < whitelist.length; i += 1) {
    const rawPattern = whitelist[i];
    const pattern =
      typeof rawPattern === 'string' &&
      SIMPLE_WHITELIST_RE.test(rawPattern) &&
      !rawPattern.startsWith('www.') &&
      !rawPattern.startsWith('.') &&
      !rawPattern.endsWith('.')
        ? rawPattern
        : normalizeWhitelistPattern(rawPattern);
    if (!pattern) continue;
    if (
      rawHost === pattern ||
      rawHost.endsWith(`.${pattern}`) ||
      strippedHost === pattern ||
      strippedHost.endsWith(`.${pattern}`)
    ) {
      return true;
    }
  }
  return false;
}
