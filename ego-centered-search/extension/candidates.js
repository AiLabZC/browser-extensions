// Pure search candidate builder & safe math evaluator; zero DOM/network access.
(() => {
  const RAW_QUICK_SITES = [
    { title: 'GitHub', host: 'github.com', url: 'https://github.com', aliases: ['gh', 'github', '代码', '仓库'] },
    { title: '哔哩哔哩', host: 'bilibili.com', url: 'https://www.bilibili.com', aliases: ['bili', 'bilibili', 'bzhan', 'b站', '哔哩哔哩'] },
    { title: 'YouTube', host: 'youtube.com', url: 'https://www.youtube.com', aliases: ['yt', 'youtube', '油管'] },
    { title: 'ChatGPT', host: 'chatgpt.com', url: 'https://chatgpt.com', aliases: ['gpt', 'chatgpt', 'openai'] },
    { title: 'Claude', host: 'claude.ai', url: 'https://claude.ai', aliases: ['claude', 'anthropic'] },
    { title: 'DeepSeek', host: 'chat.deepseek.com', url: 'https://chat.deepseek.com', aliases: ['ds', 'deepseek', '深度求索'] },
    { title: 'Google', host: 'google.com', url: 'https://www.google.com', aliases: ['gg', 'google', '谷歌'] },
    { title: '知乎', host: 'zhihu.com', url: 'https://www.zhihu.com', aliases: ['zhihu', 'zh', '知乎'] },
    { title: 'Figma', host: 'figma.com', url: 'https://www.figma.com', aliases: ['figma', '设计'] },
    { title: 'Notion', host: 'notion.so', url: 'https://www.notion.so', aliases: ['notion', '笔记'] },
    { title: 'Linear', host: 'linear.app', url: 'https://linear.app', aliases: ['linear'] },
    { title: 'MDN Web Docs', host: 'developer.mozilla.org', url: 'https://developer.mozilla.org', aliases: ['mdn', 'docs', 'js', 'css'] },
    { title: 'Vercel', host: 'vercel.com', url: 'https://vercel.com', aliases: ['vercel'] },
    { title: 'Cloudflare', host: 'dash.cloudflare.com', url: 'https://dash.cloudflare.com', aliases: ['cf', 'cloudflare'] },
    { title: 'Excalidraw', host: 'excalidraw.com', url: 'https://excalidraw.com', aliases: ['excalidraw', '白板', '画图'] },
    { title: 'Spotify', host: 'open.spotify.com', url: 'https://open.spotify.com', aliases: ['spotify', '音乐'] },
    { title: 'X (Twitter)', host: 'x.com', url: 'https://x.com', aliases: ['x', 'twitter', '推特'] },
    { title: 'Obsidian', host: 'obsidian.md', url: 'https://obsidian.md', aliases: ['obsidian', 'ob'] },
    { title: 'V2EX', host: 'v2ex.com', url: 'https://www.v2ex.com', aliases: ['v2ex', 'v2'] },
    { title: '豆瓣', host: 'douban.com', url: 'https://www.douban.com', aliases: ['douban', 'db', '豆瓣'] },
    { title: '小红书', host: 'xiaohongshu.com', url: 'https://www.xiaohongshu.com', aliases: ['xhs', 'xiaohongshu', '小红书'] },
  ];

  const QUICK_SITES = Object.freeze(
    RAW_QUICK_SITES.map((s) =>
      Object.freeze({
        ...s,
        titleLower: s.title.toLowerCase(),
        hostLower: s.host.toLowerCase(),
        hostClean: s.host.replace(/^www\./, '').toLowerCase(),
        aliasesLower: s.aliases.map((a) => a.toLowerCase()),
        dedupKey: `::${s.url.toLowerCase()}`,
      }),
    ),
  );

  const SPACE_RE = /\s/;
  const UNSAFE_SCHEME_RE = /^(javascript|data|mailto|vbscript):/i;
  const SAFE_SCHEME_RE = /^(https?|chrome|chrome-extension|ego):\/\//i;
  const ANY_SCHEME_RE = /^[a-z][a-z\d+.-]*:/i;
  const LOCALHOST_PORT_RE = /^localhost:\d+/i;
  const HOST_PORT_PATH_RE = /^[^/:]+:\d+(?:[/?#]|$)/;
  const LOCAL_HOST_RE = /^(localhost|\[[\da-f:]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i;
  const DOMAIN_DIRECT_RE = /^[^/:]+\.[a-zA-Z\u4e00-\u9fff]{2,}$/;
  const DOMAIN_SUB_RE = /^[^/:]+(?:\.[^/:.]+)+(?::\d+)?(?:[/?#]|$)/;
  const TLD_RE = /[a-zA-Z\u4e00-\u9fff]{2,}$/;
  const MATH_OP_RE = /[+\-*/%^]/;
  const MATH_MULT_RE = /×/g;
  const MATH_DIV_RE = /÷/g;
  const MATH_MINUS_RE = /−/g;
  const HAS_SCHEME_RE = /^[a-z]+:\/\//i;
  const WWW_PREFIX_RE = /^www\./;

  function looksLikeUrl(raw) {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value || SPACE_RE.test(value)) return false;
    if (!value.includes('.') && !value.includes(':')) return false;
    if (UNSAFE_SCHEME_RE.test(value)) return false;
    if (SAFE_SCHEME_RE.test(value)) {
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    }
    if (ANY_SCHEME_RE.test(value) && !LOCALHOST_PORT_RE.test(value) && !HOST_PORT_PATH_RE.test(value)) {
      return false;
    }
    if (LOCAL_HOST_RE.test(value)) {
      try {
        new URL(`http://${value}`);
        return true;
      } catch {
        return false;
      }
    }
    const hostPart = value.split(/[/?#]/, 1)[0].split(':', 1)[0];
    if (DOMAIN_DIRECT_RE.test(hostPart) || (DOMAIN_SUB_RE.test(value) && TLD_RE.test(hostPart.split('.').pop() || ''))) {
      try {
        new URL(`https://${value}`);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  function tokenizeMath(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (ch === ' ' || ch === '\t') {
        i += 1;
        continue;
      }
      if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '^' || ch === '(' || ch === ')') {
        tokens.push(ch);
        i += 1;
        continue;
      }
      if ((ch >= '0' && ch <= '9') || ch === '.') {
        let j = i;
        let dotCount = 0;
        while (j < expr.length && ((expr[j] >= '0' && expr[j] <= '9') || expr[j] === '.')) {
          if (expr[j] === '.') dotCount += 1;
          if (dotCount > 1) return null;
          j += 1;
        }
        const numStr = expr.slice(i, j);
        if (numStr === '.') return null;
        const num = Number(numStr);
        if (!Number.isFinite(num)) return null;
        tokens.push(num);
        i = j;
        continue;
      }
      return null;
    }
    return tokens;
  }

  function evaluateMath(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 96) return null;
    const normalized = trimmed.replace(MATH_MULT_RE, '*').replace(MATH_DIV_RE, '/').replace(MATH_MINUS_RE, '-');
    if (!MATH_OP_RE.test(normalized)) return null;
    const tokens = tokenizeMath(normalized);
    if (!tokens || tokens.length < 3) return null;

    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseExpr() {
      let left = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = consume();
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parsePower();
      while (peek() === '*' || peek() === '/' || peek() === '%') {
        const op = consume();
        const right = parsePower();
        if (op === '*') left *= right;
        else if (op === '/') {
          if (right === 0) throw new Error('div0');
          left /= right;
        } else {
          if (right === 0) throw new Error('mod0');
          left %= right;
        }
      }
      return left;
    }

    function parsePower() {
      const base = parseUnary();
      if (peek() === '^') {
        consume();
        const exp = parsePower();
        return Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary() {
      if (peek() === '+' || peek() === '-') {
        const op = consume();
        const val = parseUnary();
        return op === '-' ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (typeof tok === 'number') {
        consume();
        return tok;
      }
      if (tok === '(') {
        consume();
        const val = parseExpr();
        if (consume() !== ')') throw new Error('paren');
        return val;
      }
      throw new Error('token');
    }

    try {
      const result = parseExpr();
      if (pos !== tokens.length || !Number.isFinite(result)) return null;
      const cleaned = Object.is(result, -0) ? 0 : Number(result.toPrecision(12));
      if (!Number.isFinite(cleaned)) return null;
      return String(cleaned);
    } catch {
      return null;
    }
  }

  function highlightMatch(text, query) {
    const str = typeof text === 'string' ? text : '';
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) return { before: str, match: '', after: '' };
    const idx = str.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return { before: str, match: '', after: '' };
    return {
      before: str.slice(0, idx),
      match: str.slice(idx, idx + q.length),
      after: str.slice(idx + q.length),
    };
  }

  function normalizeHostForDedup(raw) {
    try {
      const withScheme = HAS_SCHEME_RE.test(raw) ? raw : `https://${raw}`;
      return new URL(withScheme).hostname.replace(WWW_PREFIX_RE, '').toLowerCase();
    } catch {
      return '';
    }
  }

  function buildCandidates({
    input,
    mode = null,
    remoteSuggestions = [],
    history = [],
    maxTotal = 7,
  } = {}) {
    const trimmed = typeof input === 'string' ? input.trim() : '';
    if (!trimmed) return [];

    const out = [];
    const seenKeys = new Set();
    const activeMode = mode || null;

    const addUnique = (row, dedupKey) => {
      if (out.length >= maxTotal) return false;
      const key = dedupKey || `${row.submitMode || ''}::${(row.submitQuery || row.title || '').trim().toLowerCase()}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      out.push(row);
      return true;
    };

    // 1. Primary row (index 0 — preserves exact immediate Enter behavior)
    if (activeMode === 'c') {
      addUnique({
        kind: 'chatgpt',
        title: trimmed,
        subtitle: '发送给 ChatGPT',
        submitQuery: trimmed,
        submitMode: 'c',
        icon: 'icons/chatgpt.png',
        badge: '↵ 发送',
      });
    } else if (activeMode === 'b') {
      addUnique({
        kind: 'bilibili',
        title: trimmed,
        subtitle: '在 B 站搜索',
        submitQuery: trimmed,
        submitMode: 'b',
        icon: 'icons/bilibili.ico',
        badge: '↵ 搜索',
      });
    } else if (looksLikeUrl(trimmed)) {
      addUnique({
        kind: 'url',
        title: trimmed,
        subtitle: '访问网址',
        submitQuery: trimmed,
        submitMode: null,
        badge: '↵ 访问',
      });
    } else {
      addUnique({
        kind: 'search',
        title: trimmed,
        subtitle: '默认搜索引擎',
        submitQuery: trimmed,
        submitMode: null,
        badge: '↵ 搜索',
      });
    }

    // 2. Instant arithmetic calculation
    if (!activeMode) {
      const calcResult = evaluateMath(trimmed);
      if (calcResult !== null) {
        addUnique(
          {
            kind: 'calc',
            title: `= ${calcResult}`,
            subtitle: `${trimmed} · 回车复制结果`,
            copyValue: calcResult,
            badge: '↵ 复制',
          },
          `calc::${calcResult}`,
        );
      }
    }

    // 3. Inline shortcut mode candidate (c / b)
    if (!activeMode && globalThis.EgoSearchInput?.completionFor) {
      const comp = globalThis.EgoSearchInput.completionFor(trimmed);
      if (comp) {
        addUnique(
          {
            kind: 'mode',
            modeKey: comp.key,
            title: `切换到 ${comp.label}`,
            subtitle: comp.key === 'c' ? '回车自动提问并在浮层预览回复' : '直接搜索 B 站视频与 UP 主',
            icon: comp.icon,
            badge: 'Tab',
          },
          `mode::${comp.key}`,
        );
      }
    }

    // 4. Local recent history matches (up to 2)
    const lowerTrimmed = trimmed.toLowerCase();
    let historyAdded = 0;
    if (Array.isArray(history)) {
      for (let i = 0; i < history.length; i += 1) {
        if (historyAdded >= 2 || out.length >= maxTotal) break;
        const item = history[i];
        if (!item || typeof item.query !== 'string') continue;
        const itemMode = item.mode || null;
        if (itemMode !== activeMode) continue;
        const qTrim = item.query.trim();
        if (!qTrim) continue;
        const sub = typeof item.subtitle === 'string' ? item.subtitle : '';
        if (qTrim.toLowerCase().includes(lowerTrimmed) || sub.toLowerCase().includes(lowerTrimmed)) {
          const added = addUnique({
            kind: 'history',
            title: qTrim,
            subtitle: sub || '最近搜索',
            submitQuery: qTrim,
            submitMode: itemMode,
            badge: '↵',
          });
          if (added) historyAdded += 1;
        }
      }
    }

    // 5. Common site quick-jumps (when !activeMode and length >= 2, up to 2)
    if (!activeMode && trimmed.length >= 2) {
      const primaryHost = out[0]?.kind === 'url' ? normalizeHostForDedup(trimmed) : '';
      let siteAdded = 0;
      for (let i = 0; i < QUICK_SITES.length; i += 1) {
        if (siteAdded >= 2 || out.length >= maxTotal) break;
        const site = QUICK_SITES[i];
        if (primaryHost && primaryHost === site.hostClean) continue;
        let matched =
          site.titleLower.includes(lowerTrimmed) ||
          site.hostLower.includes(lowerTrimmed);
        if (!matched) {
          for (let j = 0; j < site.aliasesLower.length; j += 1) {
            if (site.aliasesLower[j].includes(lowerTrimmed)) {
              matched = true;
              break;
            }
          }
        }
        if (matched) {
          const added = addUnique(
            {
              kind: 'site',
              title: site.title,
              subtitle: site.host,
              submitQuery: site.url,
              submitMode: null,
              badge: '↵ 访问',
            },
            site.dedupKey,
          );
          if (added) siteAdded += 1;
        }
      }
    }

    // 6. Live remote autocomplete suggestions
    if (Array.isArray(remoteSuggestions)) {
      for (let i = 0; i < remoteSuggestions.length; i += 1) {
        if (out.length >= maxTotal) break;
        const rawSuggest = remoteSuggestions[i];
        const text = typeof rawSuggest === 'string' ? rawSuggest.trim() : '';
        if (!text) continue;
        addUnique({
          kind: 'suggest',
          title: text,
          subtitle: activeMode === 'b' ? 'B 站建议' : '搜索建议',
          submitQuery: text,
          submitMode: activeMode,
          badge: '↵',
        });
      }
    }

    return out;
  }

  globalThis.EgoSearchCandidates = Object.freeze({
    QUICK_SITES,
    looksLikeUrl,
    evaluateMath,
    highlightMatch,
    buildCandidates,
  });
})();
