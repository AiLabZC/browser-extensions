(function () {
  "use strict";

  const ROOT_ID = "chatgpt-obsidian-clipper-root";
  const BUTTON_ID = "chatgpt-obsidian-clipper-button";
  const TOAST_ID = "chatgpt-obsidian-clipper-toast";
  const MATH_MARKER_ATTR = "data-chatgpt-obsidian-math-id";
  const MATH_PLACEHOLDER_ATTR = "data-chatgpt-obsidian-math-placeholder";
  const CODE_LANG_ATTR = "data-chatgpt-obsidian-code-lang";

  const STRICT_MATH_SELECTOR = [
    ".katex-display", ".katex", ".math-block", ".math-inline",
    "math-block", "math-inline", "mjx-container", "math", "[role=math]",
    "[data-math]", "[data-latex]", "[data-tex]", "[alttext]", "[data-mml-node]"
  ].join(", ");
  const LOOSE_MATH_SELECTOR = "[aria-label], img[alt], svg";
  const LATEX_EXTRACT_SELECTOR = "[data-math], [data-latex], [data-tex], [alttext]";
  const DISPLAY_CLOSEST_SELECTOR = ".katex-display, .math-block, math-block, mjx-container[display], [data-display=true], [display=block]";
  const PROSE_CONTAINER_SELECTOR = "p, h1, h2, h3, h4, h5, h6, ul, ol, pre, blockquote, message-content, model-response";

  const ARIA_LATEX_RE = /[\\_^{}]|(?:->|=>|<=|\\frac|\\text|\\begin|\\boxed)/;
  const MATH_SIG_RE = /(?:^|[\s_-])(math|mathjax|katex|mjx|latex|equation|formula)(?:$|[\s_-])/i;
  const DISPLAY_ATTR_RE = /^(true|block|display)$/i;
  const NON_LATEX_FLAG_RE = /^(?:true|false|inline|block)$/i;
  const CODE_LANG_LABEL_RE = /^[a-z0-9_+#.-]{1,24}$/i;
  const DISPLAY_ENV_RE = /\\begin\{(?:array|aligned|gathered|matrix|pmatrix|bmatrix|cases)\}/;
  const ENTITY_TEST_RE = /&(?:#\d+|#x[\da-f]+|[a-z]\w+);/i;
  const FAST_ENTITY_RE = /&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp|#0*39);/gi;
  const NAMED_ENTITY_RE = /&([a-z]\w+);/gi;
  const HEADING_RE = /^H[1-6]$/;
  const BLOCK_DISPLAY_RE = /^(block|list-item|table-cell|flow-root)$/;
  const LANG_RE = /(?:language|lang)-(.+)/;
  const INVISIBLE_RE = /[\u200b\ufeff]/g;
  const NBSP_RE = /\u00a0/g;
  const LONE_BACKSLASH_RE = /(?<!\\)\\(?=\s)/g;

  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DL", "FIELDSET",
    "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4",
    "H5", "H6", "HEADER", "HR", "MAIN", "NAV", "OL", "P", "PRE",
    "SECTION", "TABLE", "UL"
  ]);
  const TABLE_SECTION_TAGS = new Set(["THEAD", "TBODY", "TFOOT", "TR"]);
  const TABLE_CELL_TAGS = new Set(["TH", "TD"]);
  const MATH_ONLY_BLOCK_TAGS = new Set(["P", "LI", "TD", "TH", "DIV", "SECTION", "ARTICLE"]);
  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE",
    "MAT-ICON", "GEM-ICON", "GEM-POPOVER", "MESSAGE-ACTIONS",
    "COPY-BUTTON", "THUMB-UP-BUTTON", "THUMB-DOWN-BUTTON", "REGENERATE-BUTTON"
  ]);
  const SKIP_CLASSES = [
    "hide-from-message-actions",
    "cdk-visually-hidden",
    "sr-only",
    "visually-hidden",
    "code-block-decoration",
    "table-footer"
  ];
  const COMMON_NAMED_ENTITIES = {
    mdash: "\u2014", ndash: "\u2013", hellip: "\u2026",
    times: "\u00d7", divide: "\u00f7", plusmn: "\u00b1", minus: "\u2212",
    le: "\u2264", ge: "\u2265", ne: "\u2260", approx: "\u2248", infin: "\u221e",
    rarr: "\u2192", larr: "\u2190", harr: "\u2194", rArr: "\u21d2", lArr: "\u21d0", hArr: "\u21d4",
    middot: "\u00b7", bull: "\u2022", deg: "\u00b0", prime: "\u2032", Prime: "\u2033",
    lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
    forall: "\u2200", exist: "\u2203", isin: "\u2208", notin: "\u2209",
    sub: "\u2282", sup: "\u2283", sube: "\u2286", supe: "\u2287",
    cup: "\u222a", cap: "\u2229", and: "\u2227", or: "\u2228", not: "\u00ac",
    sum: "\u2211", prod: "\u220f", int: "\u222b", part: "\u2202", nabla: "\u2207",
    radic: "\u221a", prop: "\u221d", equiv: "\u2261", sim: "\u223c", cong: "\u2245",
    perp: "\u22a5", ang: "\u2220", copy: "\u00a9", reg: "\u00ae", trade: "\u2122"
  };

  let root = null;
  let button = null;
  let toast = null;
  let savedRange = null;
  let hideTimer = null;
  let toastTimer = null;
  let suppressSelectionUpdate = false;
  let isPointerDown = false;
  let buttonVisible = false;
  let viewportListenersAttached = false;
  let entityDecoder = null;
  let mathIdSeq = 0;

  function ensureUI() {
    if (root) return;
    root = document.createElement("div");
    root.id = ROOT_ID;
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    root.style.cssText = [
      "all: initial",
      "display: none",
      "position: fixed",
      "inset: 0",
      "z-index: 2147483647",
      "pointer-events: none",
      "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    ].join("; ");
    document.documentElement.appendChild(root);

    const shadow = root.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      #${BUTTON_ID} {
        position: fixed;
        left: 0;
        top: 0;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        width: 126px;
        min-width: 126px;
        max-width: 126px;
        height: 36px;
        min-height: 36px;
        max-height: 36px;
        pointer-events: auto;
        overflow: visible;
        border: 0;
        border-radius: 7px;
        padding: 0 10px;
        color: #fff !important;
        background: #7c3aed !important;
        box-shadow: 0 4px 14px rgba(0, 0, 0, .22);
        cursor: pointer;
        font: 600 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
        text-align: center;
        text-indent: 0;
        text-transform: none;
        white-space: nowrap;
        opacity: 1 !important;
        visibility: visible !important;
        transform: translate3d(var(--cx, 0px), var(--cy, 0px), 0);
        transition: transform .12s ease, background .12s ease;
      }
      #${BUTTON_ID}[hidden] { display: none !important; }
      #${BUTTON_ID}:hover { background: #6d28d9 !important; transform: translate3d(var(--cx, 0px), calc(var(--cy, 0px) - 1px), 0); }
      #${BUTTON_ID}:active { transform: translate3d(var(--cx, 0px), var(--cy, 0px), 0); }
      #${TOAST_ID} {
        position: fixed;
        left: 50%;
        bottom: 24px;
        transform: translateX(-50%);
        pointer-events: none;
        padding: 9px 13px;
        border-radius: 8px;
        color: #fff;
        background: rgba(31, 41, 55, .94);
        box-shadow: 0 4px 18px rgba(0, 0, 0, .2);
        font: 500 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        opacity: 0;
        transition: opacity .15s ease;
      }
      #${TOAST_ID}.visible { opacity: 1; }
    `;

    button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.hidden = true;
    button.setAttribute("aria-label", "复制选中内容到 Obsidian");
    button.textContent = "复制到 Obsidian";

    toast = document.createElement("div");
    toast.id = TOAST_ID;
    toast.setAttribute("role", "status");

    shadow.append(style, button, toast);

    button.addEventListener("mousedown", (event) => {
      // Prevent the button from replacing the user's text selection.
      event.preventDefault();
      suppressSelectionUpdate = true;
    });
    button.addEventListener("click", copySavedSelection);
  }

  function attachViewportListeners() {
    if (viewportListenersAttached) return;
    viewportListenersAttached = true;
    window.addEventListener("scroll", hideButton, { passive: true, capture: true });
    window.addEventListener("resize", hideButton, { passive: true });
  }

  function detachViewportListeners() {
    if (!viewportListenersAttached) return;
    viewportListenersAttached = false;
    window.removeEventListener("scroll", hideButton, true);
    window.removeEventListener("resize", hideButton);
  }

  function init() {
    const onPointerDown = (event) => {
      if (root && (event.target === root || root.contains(event.target))) return;
      isPointerDown = true;
    };
    const onPointerUp = () => {
      if (!isPointerDown) return;
      isPointerDown = false;
      scheduleSelectionUpdate();
    };

    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("mousedown", onPointerDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointerUp, { capture: true, passive: true });
    window.addEventListener("mouseup", onPointerUp, { capture: true, passive: true });
    window.addEventListener("pointercancel", onPointerUp, { capture: true, passive: true });
    window.addEventListener("blur", onPointerUp, { passive: true });

    document.addEventListener("selectionchange", () => {
      if (!isPointerDown) scheduleSelectionUpdate();
    }, true);
    document.addEventListener("mouseup", scheduleSelectionUpdate, { capture: true, passive: true });
    document.addEventListener("keyup", scheduleSelectionUpdate, { capture: true, passive: true });
  }

  function scheduleSelectionUpdate() {
    if (suppressSelectionUpdate) return;
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(updateSelectionButton, 40);
  }

  function setRootVisible(visible) {
    if (!root) return;
    root.hidden = !visible;
    root.style.display = visible ? "block" : "none";
    root.setAttribute("aria-hidden", visible ? "false" : "true");
  }

  function updateSelectionButton() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      hideButton();
      return;
    }

    const range = selection.getRangeAt(0);
    const ancestor = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentElement
      : range.commonAncestorContainer;
    if (!ancestor || !document.documentElement.contains(ancestor) || (root && root.contains(ancestor))) {
      hideButton();
      return;
    }

    const text = selection.toString();
    if (!text.trim()) {
      hideButton();
      return;
    }

    ensureUI();
    savedRange = range.cloneRange();
    let rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height && range.getClientRects) {
      const clientRects = range.getClientRects();
      for (let i = clientRects.length - 1; i >= 0; i -= 1) {
        if (clientRects[i].width || clientRects[i].height) {
          rect = clientRects[i];
          break;
        }
      }
    }
    const buttonWidth = 126;
    const buttonHeight = 36;
    const gap = 12;
    const left = Math.min(
      Math.max(8, rect.right - buttonWidth),
      Math.max(8, window.innerWidth - buttonWidth - 8)
    );
    // ChatGPT places its own selection toolbar above the selected content.
    // Put our action below the selection first so the two controls do not
    // overlap. Only move it above when the selection is too close to the
    // bottom edge of the viewport.
    const belowTop = rect.bottom + gap;
    const aboveTop = rect.top - buttonHeight - gap;
    const top = belowTop <= window.innerHeight - buttonHeight - 8
      ? belowTop
      : aboveTop >= 8
        ? aboveTop
        : Math.min(window.innerHeight - buttonHeight - 8, Math.max(8, belowTop));

    button.style.setProperty("--cx", `${Math.round(left)}px`);
    button.style.setProperty("--cy", `${Math.round(Math.max(8, top))}px`);
    button.style.willChange = "transform";
    button.hidden = false;
    buttonVisible = true;
    setRootVisible(true);
    attachViewportListeners();
  }

  function hideButton() {
    if (!buttonVisible && !savedRange) {
      suppressSelectionUpdate = false;
      return;
    }
    buttonVisible = false;
    savedRange = null;
    suppressSelectionUpdate = false;
    detachViewportListeners();
    if (!root) return;
    const keepToastVisible = toast?.classList.contains("visible");
    button.hidden = true;
    button.style.willChange = "auto";
    setRootVisible(Boolean(keepToastVisible));
  }

  async function copySavedSelection() {
    if (!savedRange) {
      showToast("没有找到选中的内容", true);
      return;
    }

    const { wrapper, mathById } = createSelectionWrapper(savedRange);
    const markdown = htmlToObsidianMarkdown(wrapper, mathById);

    if (!markdown.trim()) {
      showToast("选中的内容无法转换", true);
      return;
    }

    try {
      await navigator.clipboard.writeText(markdown);
      showToast(`已复制为 Obsidian Markdown（${markdown.length} 字符）`);
      hideButton();
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      console.error("ChatGPT → Obsidian clipboard write failed", error);
      showToast("复制失败，请检查剪贴板权限", true);
    } finally {
      suppressSelectionUpdate = false;
    }
  }

  function showToast(message, isError) {
    ensureUI();
    toast.textContent = message;
    toast.style.background = isError ? "rgba(185, 28, 28, .95)" : "rgba(31, 41, 55, .94)";
    toast.classList.add("visible");
    setRootVisible(true);
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.remove("visible");
      if (!buttonVisible) setRootVisible(false);
    }, 1800);
  }

  function htmlToObsidianMarkdown(rootNode, mathById = new Map()) {
    const markdown = convertChildren(rootNode, { listDepth: 0, inPre: false, inTable: false, mathById });
    return cleanupMarkdown(markdown);
  }

  function createSelectionWrapper(range) {
    const mathById = new Map();
    const mathRoots = findMathRootsInRange(range);
    const expanded = range.cloneRange();

    // Expand range boundaries to cover any partially selected outer math root
    // so only a single attribute needs to be tagged per formula instead of
    // mutating every nested glyph span.
    for (const mathRoot of mathRoots) {
      if (!mathRoot.parentNode) continue;
      if (mathRoot.contains(expanded.startContainer)) {
        expanded.setStartBefore(mathRoot);
      }
      if (mathRoot.contains(expanded.endContainer)) {
        expanded.setEndAfter(mathRoot);
      }
    }

    const markedElements = [];
    for (let i = 0; i < mathRoots.length; i += 1) {
      const mathElement = mathRoots[i];
      const mathContent = extractMathContent(mathElement);
      if (!mathContent.latex && !mathContent.fallback) continue;

      const id = `m${++mathIdSeq}`;
      mathById.set(id, {
        latex: mathContent.latex,
        fallback: mathContent.fallback,
        display: isDisplayMath(mathElement, mathContent.latex)
      });

      markedElements.push([mathElement, mathElement.getAttribute(MATH_MARKER_ATTR)]);
      mathElement.setAttribute(MATH_MARKER_ATTR, id);
    }

    const markedCodePres = [];
    const boundaryCodeBlocks = new Set();
    for (const boundary of [expanded.startContainer, expanded.endContainer]) {
      const boundaryEl = boundary?.nodeType === Node.ELEMENT_NODE ? boundary : boundary?.parentElement;
      const codeBlock = boundaryEl?.closest?.("code-block, .code-block");
      if (codeBlock) boundaryCodeBlocks.add(codeBlock);
    }
    for (const codeBlock of boundaryCodeBlocks) {
      const pre = codeBlock.querySelector("pre");
      if (!pre) continue;
      const lang = extractCodeLanguage(pre, codeBlock);
      if (!lang) continue;
      markedCodePres.push([pre, pre.getAttribute(CODE_LANG_ATTR)]);
      pre.setAttribute(CODE_LANG_ATTR, lang);
    }

    let fragment;
    try {
      fragment = expanded.cloneContents();
    } finally {
      for (let i = 0; i < markedElements.length; i += 1) {
        const [element, previous] = markedElements[i];
        if (previous === null) element.removeAttribute(MATH_MARKER_ATTR);
        else element.setAttribute(MATH_MARKER_ATTR, previous);
      }
      for (let i = 0; i < markedCodePres.length; i += 1) {
        const [pre, previous] = markedCodePres[i];
        if (previous === null) pre.removeAttribute(CODE_LANG_ATTR);
        else pre.setAttribute(CODE_LANG_ATTR, previous);
      }
    }

    const wrapper = document.createElement("div");
    wrapper.appendChild(fragment);
    wrapOrphanContainers(wrapper, expanded.commonAncestorContainer);
    if (mathById.size > 0) replaceMathMarkers(wrapper);
    return { wrapper, mathById };
  }

  function wrapOrphanContainers(wrapper, commonAncestor) {
    const ancestorEl = commonAncestor?.nodeType === Node.ELEMENT_NODE
      ? commonAncestor
      : commonAncestor?.parentElement;
    if (!ancestorEl) return;

    const elementChildren = Array.from(wrapper.children);

    // When a selection starts and ends inside a <table>, <tbody>, or <tr>,
    // Range.cloneContents() returns orphan <thead>/<tbody>/<tr>/<th>/<td>
    // nodes without the enclosing <table>. Re-wrap so tableMarkdown() runs.
    const hasTableSectionChild = elementChildren.some((el) => TABLE_SECTION_TAGS.has(el.tagName));
    const hasTableCellChild = elementChildren.some((el) => TABLE_CELL_TAGS.has(el.tagName));
    if (hasTableSectionChild || hasTableCellChild) {
      const table = document.createElement("table");
      if (hasTableSectionChild) {
        table.append(...wrapper.childNodes);
      } else {
        const tr = document.createElement("tr");
        tr.append(...wrapper.childNodes);
        table.appendChild(tr);
      }
      wrapper.appendChild(table);
      return;
    }

    // Re-wrap orphan <li> nodes when selecting multiple items inside one <ul>/<ol>.
    if ((ancestorEl.tagName === "UL" || ancestorEl.tagName === "OL")
      && elementChildren.some((el) => el.tagName === "LI")) {
      const list = document.createElement(ancestorEl.tagName);
      list.append(...wrapper.childNodes);
      wrapper.appendChild(list);
      return;
    }

    // Re-wrap multiple blocks selected strictly inside a <blockquote>.
    if (ancestorEl.tagName === "BLOCKQUOTE" && elementChildren.length > 0) {
      const quote = document.createElement("blockquote");
      quote.append(...wrapper.childNodes);
      wrapper.appendChild(quote);
      return;
    }

    // Re-wrap multi-line selections strictly inside a <pre> code block.
    const ancestorPre = ancestorEl.closest?.("pre");
    if (ancestorPre && !wrapper.querySelector("pre") && (wrapper.textContent || "").includes("\n")) {
      const pre = document.createElement("pre");
      const lang = extractCodeLanguage(ancestorPre);
      if (lang) pre.setAttribute(CODE_LANG_ATTR, lang);
      const code = document.createElement("code");
      code.append(...wrapper.childNodes);
      pre.appendChild(code);
      wrapper.appendChild(pre);
    }
  }

  function findMathRootsInRange(range) {
    const ancestor = range.commonAncestorContainer;
    const scopeRoot = ancestor.nodeType === Node.ELEMENT_NODE
      ? ancestor
      : ancestor.parentElement;
    if (!scopeRoot) return [];

    const matchedSet = new Set();
    let lazyRangeRect;
    const getRangeRect = () => {
      if (lazyRangeRect === undefined) {
        lazyRangeRect = range.getBoundingClientRect ? range.getBoundingClientRect() : null;
      }
      return lazyRangeRect;
    };

    const matchesRange = (element) => {
      try {
        if (range.intersectsNode(element)) return true;
      } catch {
        // Fall through to geometry check.
      }
      const rangeRect = getRangeRect();
      if (!rangeRect || (!rangeRect.width && !rangeRect.height)) return false;
      const rect = element.getBoundingClientRect();
      return rect.bottom >= rangeRect.top && rect.top <= rangeRect.bottom
        && rect.right >= rangeRect.left && rect.left <= rangeRect.right;
    };

    const consider = (element) => {
      if (!element || matchedSet.has(element)) return;
      if (!looksLikeMathElement(element)) return;
      if (matchesRange(element)) matchedSet.add(element);
    };

    const addAncestors = (node) => {
      let element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      while (element && element !== document.documentElement) {
        consider(element);
        element = element.parentElement || element.getRootNode?.().host || null;
      }
    };

    addAncestors(range.startContainer);
    if (range.endContainer !== range.startContainer) {
      addAncestors(range.endContainer);
    }

    const directChildOf = (node, offset, isEnd) => {
      if (!node) return null;
      if (node === scopeRoot) {
        const idx = isEnd ? Math.max(0, offset - 1) : offset;
        return scopeRoot.childNodes[idx] || null;
      }
      let cur = node;
      while (cur && cur.parentNode !== scopeRoot) {
        cur = cur.parentNode;
      }
      return cur;
    };

    const startChild = directChildOf(range.startContainer, range.startOffset, false);
    const endChild = directChildOf(range.endContainer, range.endOffset, true);

    const scanElement = (element) => {
      consider(element);
      if (!element.querySelectorAll) return;
      const strictNodes = element.querySelectorAll(STRICT_MATH_SELECTOR);
      for (let i = 0; i < strictNodes.length; i += 1) {
        consider(strictNodes[i]);
      }
      const looseNodes = element.querySelectorAll(LOOSE_MATH_SELECTOR);
      for (let i = 0; i < looseNodes.length; i += 1) {
        consider(looseNodes[i]);
      }
    };

    if (startChild) {
      for (let cur = startChild; cur; cur = cur === endChild ? null : cur.nextSibling) {
        if (cur.nodeType === Node.ELEMENT_NODE) {
          scanElement(cur);
        }
      }
    } else if (scopeRoot.querySelectorAll) {
      scanElement(scopeRoot);
    }

    if (matchedSet.size === 0) return [];
    if (matchedSet.size === 1) return Array.from(matchedSet);

    const roots = [];
    for (const element of matchedSet) {
      let hasMatchedAncestor = false;
      let parent = element.parentElement || element.getRootNode?.().host || null;
      while (parent) {
        if (matchedSet.has(parent)) {
          hasMatchedAncestor = true;
          break;
        }
        parent = parent.parentElement || parent.getRootNode?.().host || null;
      }
      if (!hasMatchedAncestor) roots.push(element);
    }
    return roots;
  }

  function looksLikeMathElement(element) {
    if (element.nodeType !== Node.ELEMENT_NODE) return false;
    if (element.hasAttribute("data-math")
      || element.hasAttribute("data-latex")
      || element.hasAttribute("data-tex")
      || element.hasAttribute("alttext")
      || element.hasAttribute("data-mml-node")) {
      return true;
    }

    const tag = element.localName || "";
    if (tag === "math" || tag === "mjx-container" || tag === "math-inline" || tag === "math-block") {
      return true;
    }

    const classList = element.classList;
    if (classList.contains("katex") || classList.contains("katex-display")
      || classList.contains("math-inline") || classList.contains("math-block")) {
      return true;
    }

    const ariaLabel = element.getAttribute("aria-label");
    const className = typeof element.className === "string" ? element.className : "";
    const role = element.getAttribute("role");
    const testId = element.getAttribute("data-testid");
    const looseMatch = Boolean(
      (ariaLabel && ARIA_LATEX_RE.test(ariaLabel))
      || (className && MATH_SIG_RE.test(className))
      || (role && MATH_SIG_RE.test(role))
      || (testId && MATH_SIG_RE.test(testId))
    );
    if (!looseMatch) return false;
    // Guard against conversation/response wrappers whose feature-flag classes
    // happen to contain "math" (e.g. "enable-math-rendering").
    if (element.querySelector?.(PROSE_CONTAINER_SELECTOR)) return false;
    return true;
  }

  function shouldSkipElement(element) {
    if (SKIP_TAGS.has(element.tagName)) return true;
    if (element.hasAttribute("hide-from-message-actions")) return true;
    const classes = element.classList;
    for (let i = 0; i < SKIP_CLASSES.length; i += 1) {
      if (classes.contains(SKIP_CLASSES[i])) return true;
    }
    return false;
  }

  function replaceMathMarkers(wrapper) {
    const marked = wrapper.querySelectorAll(`[${MATH_MARKER_ATTR}]`);
    for (let i = 0; i < marked.length; i += 1) {
      const element = marked[i];
      if (!element.parentNode || !wrapper.contains(element)) continue;
      const id = element.getAttribute(MATH_MARKER_ATTR);
      const placeholder = document.createElement("span");
      placeholder.setAttribute(MATH_PLACEHOLDER_ATTR, id);
      element.replaceWith(placeholder);
    }
  }

  function convertChildren(node, context) {
    let out = "";
    for (let child = node.firstChild; child; child = child.nextSibling) {
      out += convertNode(child, context);
    }
    return out;
  }

  function convertNode(node, context) {
    if (node.nodeType === Node.TEXT_NODE) {
      return normalizeText(node.nodeValue || "", context.inPre);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";

    const element = node;
    const mathPlaceholder = element.getAttribute(MATH_PLACEHOLDER_ATTR);
    if (mathPlaceholder) {
      const math = context.mathById?.get(mathPlaceholder);
      return math ? mathMarkdown(math.latex, math.display && !context.inTable, math.fallback) : "";
    }

    const tag = element.tagName;
    if (tag === "BR") return "\n";
    if (shouldSkipElement(element)) return "";

    const classes = element.classList;
    if (classes.contains("katex-display") || classes.contains("math-block") || tag === "MATH-BLOCK") {
      return convertMath(element, true);
    }
    if (classes.contains("katex") || classes.contains("math-inline") || tag === "MATH-INLINE") {
      return convertMath(element, false);
    }
    if (tag === "MJX-CONTAINER" || tag === "MATH" || element.hasAttribute("data-math")) {
      return convertMath(element, isDisplayMath(element));
    }

    const mathNode = element.getAttribute("data-mml-node");
    if (mathNode === "mtable") return `\n\n${convertChildren(element, context)}\n\n`;
    if (mathNode === "mtr") return `\n${convertChildren(element, context).trim()}\n`;
    if (mathNode === "mtd") {
      const cell = convertChildren(element, context).trim();
      return cell ? `${cell} ` : "";
    }
    if (mathNode === "math") return convertMath(element, isDisplayMath(element));
    if (tag === "MJX-MTABLE" || tag === "MTABLE") {
      return `\n\n${convertChildren(element, context)}\n\n`;
    }
    if (tag === "MJX-MTR" || tag === "MTR") {
      return `\n${convertChildren(element, context).trim()}\n`;
    }
    if (tag === "MJX-MTD" || tag === "MTD") {
      const cell = convertChildren(element, context).trim();
      return cell ? `${cell} ` : "";
    }
    if (tag === "IMG") return imageMarkdown(element);
    if (tag === "HR") return "\n\n---\n\n";
    if (tag === "CODE-BLOCK" || (classes.contains("code-block") && element.querySelector("pre"))) {
      return geminiCodeBlockMarkdown(element, context);
    }
    if (tag === "PRE") return codeBlockMarkdown(element);
    if (tag === "TABLE") return tableMarkdown(element, context);
    if (tag === "UL" || tag === "OL") return listMarkdown(element, context);
    if (tag === "BLOCKQUOTE") return blockquoteMarkdown(element, context);
    if (HEADING_RE.test(tag)) {
      const level = Number(tag.charCodeAt(1) - 48);
      return `\n\n${"#".repeat(level)} ${convertChildren(element, context).trim()}\n\n`;
    }
    if (tag === "LI") return convertChildren(element, context);
    if (tag === "STRONG" || tag === "B") return wrapInline("**", convertChildren(element, context));
    if (tag === "EM" || tag === "I") return wrapInline("*", convertChildren(element, context));
    if (tag === "DEL" || tag === "S") return wrapInline("~~", convertChildren(element, context));
    if (tag === "CODE") return inlineCodeMarkdown(element);
    if (tag === "A") return linkMarkdown(element, context);

    const inner = convertChildren(element, context);
    return BLOCK_TAGS.has(tag) ? `\n\n${inner}\n\n` : inner;
  }

  function normalizeText(text, inPre) {
    if (inPre) return text.replace(NBSP_RE, " ");
    return text.replace(INVISIBLE_RE, "")
      .replace(NBSP_RE, " ")
      .replace(/[ \t]*\n[ \t]*/g, "\n");
  }

  function wrapInline(marker, content) {
    const value = content.trim();
    return value ? `${marker}${value}${marker}` : "";
  }

  function inlineCodeMarkdown(element) {
    const text = (element.textContent || "").replace(/\s+/g, " ").trim();
    if (!text) return "";
    const fence = "`".repeat(Math.max(1, maxBacktickRun(text) + 1));
    return `${fence}${text}${fence}`;
  }

  function extractCodeLanguage(pre, codeBlock) {
    const code = pre.querySelector("code") || pre;
    const classes = code.classList;
    for (let i = 0; i < classes.length; i += 1) {
      const match = classes[i].match(LANG_RE);
      if (match) return match[1];
    }
    const annotated = pre.getAttribute(CODE_LANG_ATTR);
    if (annotated) return annotated;

    const block = codeBlock || pre.closest?.("code-block, .code-block");
    if (block) {
      const header = block.querySelector(".code-block-decoration");
      if (header) {
        const candidates = header.querySelectorAll("span");
        for (let i = 0; i < candidates.length; i += 1) {
          const span = candidates[i];
          if (span.closest("button, mat-icon, gem-icon")) continue;
          const label = (span.textContent || "").trim();
          if (label && CODE_LANG_LABEL_RE.test(label)) {
            return label.toLowerCase();
          }
        }
      }
    }
    return "";
  }

  function geminiCodeBlockMarkdown(block, context) {
    const pre = block.querySelector("pre");
    if (!pre) return convertChildren(block, context);
    const language = extractCodeLanguage(pre, block);
    return codeBlockMarkdown(pre, language);
  }

  function codeBlockMarkdown(pre, explicitLanguage) {
    const code = pre.querySelector("code") || pre;
    const text = (code.textContent || "").replace(INVISIBLE_RE, "").replace(NBSP_RE, " ");
    const language = explicitLanguage !== undefined ? explicitLanguage : extractCodeLanguage(pre);
    const fence = "`".repeat(Math.max(3, maxBacktickRun(text) + 1));
    return `\n\n${fence}${language}\n${text.replace(/\n+$/, "")}\n${fence}\n\n`;
  }

  function maxBacktickRun(text) {
    let maximum = 0;
    let current = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 96) {
        current += 1;
        if (current > maximum) maximum = current;
      } else {
        current = 0;
      }
    }
    return maximum;
  }

  function listMarkdown(list, context) {
    const ordered = list.tagName === "OL";
    const items = [];
    for (let child = list.firstElementChild; child; child = child.nextElementSibling) {
      if (child.tagName === "LI") items.push(child);
    }
    if (!items.length) return convertChildren(list, context);

    const indent = "  ".repeat(context.listDepth || 0);
    const lines = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      let body = "";
      let nested = "";
      for (let child = item.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === "UL" || child.tagName === "OL")) {
          nested += listMarkdown(child, { ...context, listDepth: (context.listDepth || 0) + 1 });
        } else {
          body += convertNode(child, context);
        }
      }
      const marker = ordered ? `${index + 1}. ` : "- ";
      lines.push(`${indent}${marker}${body.trim()}${nested ? `\n${nested.trimEnd()}` : ""}`);
    }
    return `\n\n${lines.join("\n")}\n\n`;
  }

  function blockquoteMarkdown(element, context) {
    const text = cleanupMarkdown(convertChildren(element, context));
    return text ? `\n\n${text.split("\n").map((line) => `> ${line}`).join("\n")}\n\n` : "";
  }

  function tableMarkdown(table, context) {
    const trNodes = table.querySelectorAll("tr");
    const rows = [];
    let maxWidth = 0;
    const cellCtx = { ...context, listDepth: 0, inPre: false, inTable: true };

    for (let r = 0; r < trNodes.length; r += 1) {
      const rowCells = [];
      for (let cell = trNodes[r].firstElementChild; cell; cell = cell.nextElementSibling) {
        if (cell.tagName === "TD" || cell.tagName === "TH") {
          rowCells.push(escapeTableCell(cleanupMarkdown(convertChildren(cell, cellCtx))));
        }
      }
      if (rowCells.length) {
        rows.push(rowCells);
        if (rowCells.length > maxWidth) maxWidth = rowCells.length;
      }
    }

    if (!rows.length) return cleanupMarkdown(table.textContent || "");

    const lines = [];
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      while (row.length < maxWidth) row.push("");
      lines.push(`| ${row.join(" | ")} |`);
      if (r === 0) {
        lines.push(`| ${Array(maxWidth).fill("---").join(" | ")} |`);
      }
    }
    return `\n\n${lines.join("\n")}\n\n`;
  }

  function escapeTableCell(text) {
    return text.replace(/\|/g, "\\|").replace(/\n+/g, " ").trim();
  }

  function linkMarkdown(element, context) {
    const label = cleanupMarkdown(convertChildren(element, context)).trim();
    const href = element.getAttribute("href") || "";
    if (!href || href.startsWith("#")) return label;
    return label ? `[${label}](${href})` : href;
  }

  function imageMarkdown(element) {
    const source = element.getAttribute("src") || element.getAttribute("data-src") || "";
    if (!source) return "";
    return `![${element.getAttribute("alt") || "image"}](${source})`;
  }

  function convertMath(element, display) {
    const mathContent = extractMathContent(element);
    return mathMarkdown(mathContent.latex, display, mathContent.fallback);
  }

  function readMathAttr(node, attr) {
    const val = node?.getAttribute?.(attr);
    if (!val) return "";
    const trimmed = val.trim();
    return trimmed && !NON_LATEX_FLAG_RE.test(trimmed) ? trimmed : "";
  }

  function readFirstMathAttr(node) {
    if (!node) return "";
    return readMathAttr(node, "data-math")
      || readMathAttr(node, "data-latex")
      || readMathAttr(node, "data-tex")
      || readMathAttr(node, "alttext");
  }

  function extractMathLatex(element) {
    const annotation = element.querySelector('annotation[encoding="application/x-tex"]') || element.querySelector("annotation");
    const ownAttr = readFirstMathAttr(element);
    const nestedSource = ownAttr ? null : element.querySelector(LATEX_EXTRACT_SELECTOR);
    const ariaLabel = element.getAttribute("aria-label") || "";
    const ariaLooksLikeLatex = ariaLabel ? ARIA_LATEX_RE.test(ariaLabel) : false;
    return normalizeMathLatex(annotation?.textContent
      || ownAttr
      || readFirstMathAttr(nestedSource)
      || element.getAttribute("alt")
      || (ariaLooksLikeLatex ? ariaLabel : "")
      || "");
  }

  function extractMathContent(element) {
    const latex = extractMathLatex(element);
    if (latex) return { latex, fallback: "" };

    const rowNodes = element.querySelectorAll('mjx-mtr, mtr, tr, [data-mml-node="mtr"]');
    const rows = [];
    for (let i = 0; i < rowNodes.length; i += 1) {
      const value = normalizeMathFallback(rowNodes[i].textContent || "");
      if (value) rows.push(value);
    }
    const fallback = rows.length
      ? rows.join("\n")
      : normalizeMathFallback(element.getAttribute("aria-label") || element.textContent || "");
    return { latex: "", fallback };
  }

  function normalizeMathFallback(text) {
    return decodeHtmlEntities(text)
      .replace(INVISIBLE_RE, "")
      .replace(NBSP_RE, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function normalizeMathLatex(text) {
    let value = decodeHtmlEntities(text)
      .replace(INVISIBLE_RE, "")
      .replace(NBSP_RE, " ")
      .replace(LONE_BACKSLASH_RE, "")
      .replace(/[ \t]+/g, " ")
      .trim();

    if (value.startsWith("$$") && value.endsWith("$$")) {
      value = value.slice(2, -2).trim();
    } else if (value.startsWith("\\[") && value.endsWith("\\]")) {
      value = value.slice(2, -2).trim();
    } else if (value.startsWith("$") && value.endsWith("$")) {
      value = value.slice(1, -1).trim();
    } else if (value.startsWith("\\(") && value.endsWith("\\)")) {
      value = value.slice(2, -2).trim();
    }
    return value;
  }

  function decodeCommonEntitiesOnce(value) {
    return value.replace(FAST_ENTITY_RE, (full, body) => {
      const lower = body.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos" || lower === "#39" || lower === "#039") return "'";
      if (lower === "nbsp") return "\u00a0";
      if (lower.startsWith("#x")) {
        const cp = parseInt(lower.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      if (lower.startsWith("#")) {
        const cp = parseInt(lower.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      return full;
    });
  }

  function decodeHtmlEntities(text) {
    let value = String(text || "");
    if (!ENTITY_TEST_RE.test(value)) return value;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let decoded = decodeCommonEntitiesOnce(value);
      if (NAMED_ENTITY_RE.test(decoded)) {
        NAMED_ENTITY_RE.lastIndex = 0;
        decoded = decoded.replace(NAMED_ENTITY_RE, (full, name) => (
          Object.prototype.hasOwnProperty.call(COMMON_NAMED_ENTITIES, name)
            ? COMMON_NAMED_ENTITIES[name]
            : full
        ));
      }
      NAMED_ENTITY_RE.lastIndex = 0;
      if (NAMED_ENTITY_RE.test(decoded)) {
        try {
          if (!entityDecoder) entityDecoder = document.createElement("textarea");
          entityDecoder.innerHTML = decoded;
          decoded = entityDecoder.value;
        } catch {
          // Trusted Types CSP may block innerHTML; keep pure-JS decoded output.
        }
      }
      NAMED_ENTITY_RE.lastIndex = 0;
      if (decoded === value) break;
      value = decoded;
    }
    return value;
  }

  function isDisplayMath(element, preExtractedLatex) {
    if (element.classList.contains("katex-display")
      || element.classList.contains("math-block")
      || element.localName === "math-block") {
      return true;
    }
    const displayAttribute = element.getAttribute("display") || "";
    if (DISPLAY_ATTR_RE.test(displayAttribute)) return true;
    if (element.closest?.(DISPLAY_CLOSEST_SELECTOR)) return true;
    const source = preExtractedLatex !== undefined ? preExtractedLatex : extractMathLatex(element);
    if (DISPLAY_ENV_RE.test(source)) return true;
    if (element.classList.contains("math-inline") || element.localName === "math-inline") {
      return false;
    }
    return isMathOnlyBlock(element);
  }

  function isMathOnlyBlock(element) {
    const mathText = normalizeMathFallback(element.textContent || "");
    if (!mathText) return false;

    const ownStyle = window.getComputedStyle?.(element);
    if (ownStyle?.display === "block" || ownStyle?.display === "flow-root") return true;

    let ancestor = element.parentElement;
    for (let depth = 0; ancestor && depth < 6; depth += 1, ancestor = ancestor.parentElement) {
      const tag = ancestor.tagName;
      let isBlock = MATH_ONLY_BLOCK_TAGS.has(tag);
      if (!isBlock) {
        const style = window.getComputedStyle?.(ancestor);
        isBlock = BLOCK_DISPLAY_RE.test(style?.display || "");
      }
      if (isBlock && normalizeMathFallback(ancestor.textContent || "") === mathText) {
        return true;
      }
    }
    return false;
  }

  function mathMarkdown(latex, display, fallback = "") {
    if (!latex) {
      if (!fallback) return "";
      return display || /\r?\n/.test(fallback)
        ? `\n\n$$\n${fallback}\n$$\n\n`
        : `$${fallback}$`;
    }
    const hasLineBreak = /\r?\n/.test(latex) || /\\\\/.test(latex);
    return display || hasLineBreak
      ? `\n\n$$\n${latex}\n$$\n\n`
      : `$${latex}$`;
  }

  function cleanupMarkdown(markdown) {
    const protectedBlocks = [];
    const protectedMarkdown = markdown.replace(/```[\s\S]*?```|\$\$[\s\S]*?\$\$/g, (block) => {
      const token = `\u0000OBSIDIAN_BLOCK_${protectedBlocks.length}\u0000`;
      protectedBlocks.push(block);
      return token;
    });

    let cleaned = protectedMarkdown
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{2,}/g, "\n")
      .trim();

    // Obsidian / GFM requires a blank line around Markdown tables when adjacent
    // to paragraphs or lists; otherwise Obsidian renders raw pipe text.
    cleaned = cleaned.replace(
      /(^|\n)(\|[^\n]+\|\n\|(?: --- \|)+(?:\n\|[^\n]+\|)*)(?=\n|$)/g,
      (match, prefix, table, offset, full) => {
        const hasAfter = offset + match.length < full.length;
        return `${prefix ? "\n\n" : ""}${table}${hasAfter ? "\n" : ""}`;
      }
    ).replace(/\n{3,}/g, "\n\n");

    for (let index = 0; index < protectedBlocks.length; index += 1) {
      const block = protectedBlocks[index];
      cleaned = cleaned.replace(`\u0000OBSIDIAN_BLOCK_${index}\u0000`, () => block);
    }
    return cleaned;
  }

  init();
})();
