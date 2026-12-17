const api = globalThis.browser ?? globalThis.chrome;
const STORAGE_KEY = "promptManagerData";
const WARM_KEY = "promptManagerWarm_v1";

const DEFAULT_PROMPTS = [
  {
    id: "builtin-explain",
    title: "把概念讲明白",
    category: "学习",
    content:
      "请用通俗但准确的方式解释我给出的概念。先给出一句话定义，再说明核心机制、关键变量、一个具体例子、常见误区和适用边界。最后用 3 个问题检查我是否真正理解。",
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: "builtin-review",
    title: "提炼成知识骨架",
    category: "学习",
    content:
      "请把下面的内容压缩成可快速复习的知识骨架。输出：核心结论、关键变量、因果/推导路径、适用边界、一个例子、我最容易混淆的地方。不要复述全文。",
    createdAt: 2,
    updatedAt: 2
  },
  {
    id: "builtin-code-review",
    title: "代码审查",
    category: "编程",
    content:
      "请审查下面的代码。先说明它的意图和执行路径，再按严重程度列出 bug、边界条件、可维护性问题和安全风险。给出最小必要修改，并解释每个修改的原因。",
    createdAt: 3,
    updatedAt: 3
  }
];

const state = {
  prompts: [],
  selectedId: null,
  category: "全部",
  view: "list",
  openMenuId: null,
  toastTimer: null,
};

const $ = (id) => document.getElementById(id);
const els = {
  categoryFilter: $("categoryFilter"),
  promptList: $("promptList"),
  listView: $("listView"),
  editorPane: $("editorPane"),
  form: $("promptForm"),
  emptyState: $("emptyState"),
  title: $("titleInput"),
  category: $("categoryInput"),
  content: $("contentInput"),
  toast: $("toast")
};

const categoryBtnMap = new Map();
const rowMap = new Map();
let lastCategoriesKey = "";
let lastListKey = "";
let lastPromptsJson = "";

function uid(prefix = "prompt") {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizePrompt(raw) {
  const now = Date.now();
  return {
    id: String(raw.id || uid()),
    title: String(raw.title || "未命名提示词").slice(0, 80),
    category: String(raw.category || "未分类").slice(0, 30),
    content: String(raw.content || ""),
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || now
  };
}

function sortPromptsInPlace(list) {
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list;
}

function readWarmPrompts() {
  try {
    const raw = globalThis.localStorage?.getItem(WARM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      return sortPromptsInPlace(parsed.map(normalizePrompt));
    }
  } catch {
    // Ignore localStorage failures in restricted environments.
  }
  return null;
}

function writeWarmPrompts(prompts) {
  try {
    globalThis.localStorage?.setItem(WARM_KEY, JSON.stringify(prompts));
  } catch {
    // Ignore quota failures.
  }
}

async function persist() {
  sortPromptsInPlace(state.prompts);
  lastPromptsJson = JSON.stringify(state.prompts);
  writeWarmPrompts(state.prompts);
  await api.storage.local.set({
    [STORAGE_KEY]: { version: 1, prompts: state.prompts }
  });
}

async function loadData() {
  const warm = readWarmPrompts();
  if (warm) {
    state.prompts = warm;
    state.selectedId = warm[0]?.id || null;
    lastPromptsJson = JSON.stringify(warm);
    renderAll();
  }

  const stored = await api.storage.local.get(STORAGE_KEY);
  const rawPrompts = stored?.[STORAGE_KEY]?.prompts;
  const hasStored = Array.isArray(rawPrompts) && rawPrompts.length > 0;
  const authoritative = sortPromptsInPlace((hasStored ? rawPrompts : DEFAULT_PROMPTS).map(normalizePrompt));
  const authJson = JSON.stringify(authoritative);

  if (!hasStored) {
    state.prompts = authoritative;
    state.selectedId = authoritative[0]?.id || null;
    await persist();
    renderAll();
    return;
  }

  if (authJson !== lastPromptsJson) {
    state.prompts = authoritative;
    if (!state.prompts.some((p) => p.id === state.selectedId)) {
      state.selectedId = state.prompts[0]?.id || null;
    }
    lastPromptsJson = authJson;
    writeWarmPrompts(state.prompts);
    renderAll();
  }
}

function getSelected() {
  return state.prompts.find((prompt) => prompt.id === state.selectedId) || null;
}

function filteredPrompts() {
  if (state.category === "全部") return state.prompts;
  return state.prompts.filter((prompt) => prompt.category === state.category);
}

function setActiveCategoryTab(nextCategory) {
  if (state.category === nextCategory) return;
  const prevBtn = categoryBtnMap.get(state.category);
  if (prevBtn) {
    prevBtn.classList.remove("active");
    prevBtn.setAttribute("aria-selected", "false");
  }
  state.category = nextCategory;
  const nextBtn = categoryBtnMap.get(nextCategory);
  if (nextBtn) {
    nextBtn.classList.add("active");
    nextBtn.setAttribute("aria-selected", "true");
  }
}

function renderCategories() {
  const seen = new Set();
  const categories = [];
  for (let i = 0; i < state.prompts.length; i += 1) {
    const cat = state.prompts[i].category;
    if (cat && !seen.has(cat)) {
      seen.add(cat);
      categories.push(cat);
    }
  }
  categories.sort();
  if (state.category !== "全部" && !seen.has(state.category)) {
    state.category = "全部";
  }

  const allTabs = ["全部", ...categories];
  const key = allTabs.join("\u0000");
  if (key !== lastCategoriesKey) {
    lastCategoriesKey = key;
    categoryBtnMap.clear();
    const frag = document.createDocumentFragment();
    for (let i = 0; i < allTabs.length; i += 1) {
      const cat = allTabs[i];
      const active = cat === state.category;
      const btn = document.createElement("button");
      btn.className = active ? "category-tab active" : "category-tab";
      btn.type = "button";
      btn.role = "tab";
      btn.setAttribute("aria-selected", String(active));
      btn.dataset.category = cat;
      btn.textContent = cat;
      categoryBtnMap.set(cat, btn);
      frag.appendChild(btn);
    }
    els.categoryFilter.replaceChildren(frag);
  } else {
    for (const [cat, btn] of categoryBtnMap) {
      const active = cat === state.category;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    }
  }
}

function createPromptRow(prompt) {
  const selected = prompt.id === state.selectedId;
  const menuOpen = prompt.id === state.openMenuId;

  const row = document.createElement("div");
  row.className = selected ? "prompt-row selected" : "prompt-row";
  row.dataset.rowId = prompt.id;

  const itemBtn = document.createElement("button");
  itemBtn.className = "prompt-item";
  itemBtn.type = "button";
  itemBtn.dataset.id = prompt.id;
  itemBtn.title = "点击复制";

  const main = document.createElement("span");
  main.className = "prompt-item-main";
  const titleSpan = document.createElement("span");
  titleSpan.className = "prompt-item-title";
  titleSpan.textContent = prompt.title;
  const previewSpan = document.createElement("span");
  previewSpan.className = "prompt-item-preview";
  previewSpan.textContent = prompt.content || "还没有内容";
  main.append(titleSpan, previewSpan);

  const metaSpan = document.createElement("span");
  metaSpan.className = "prompt-item-meta";
  metaSpan.textContent = prompt.category;

  itemBtn.append(main, metaSpan);

  const menuBtn = document.createElement("button");
  menuBtn.className = "prompt-menu-button ghost";
  menuBtn.type = "button";
  menuBtn.dataset.menuId = prompt.id;
  menuBtn.setAttribute("aria-label", "更多操作");
  menuBtn.title = "更多操作";
  menuBtn.textContent = "⋯";

  const menu = document.createElement("div");
  menu.className = menuOpen ? "prompt-menu open" : "prompt-menu";
  menu.dataset.menuFor = prompt.id;
  menu.hidden = !menuOpen;

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.dataset.action = "edit";
  editBtn.dataset.actionId = prompt.id;
  editBtn.textContent = "编辑";

  const delBtn = document.createElement("button");
  delBtn.className = "danger";
  delBtn.type = "button";
  delBtn.dataset.action = "delete";
  delBtn.dataset.actionId = prompt.id;
  delBtn.textContent = "删除";

  menu.append(editBtn, delBtn);
  row.append(itemBtn, menuBtn, menu);
  return { row, menu };
}

function renderList(force = false) {
  const prompts = filteredPrompts();
  const listKey = prompts.length
    ? `${state.category}\u0001${prompts.map((p) => `${p.id}:${p.updatedAt}`).join(",")}`
    : `empty:${state.prompts.length > 0}`;

  if (!force && listKey === lastListKey) {
    return;
  }
  lastListKey = listKey;
  rowMap.clear();

  if (!prompts.length) {
    if (state.prompts.length) {
      const empty = document.createElement("div");
      empty.className = "empty-list";
      empty.append("这个分类还没有提示词。", document.createElement("br"), "可以切换分类。");
      els.promptList.replaceChildren(empty);
    } else {
      els.promptList.replaceChildren();
    }
    return;
  }

  const frag = document.createDocumentFragment();
  for (let i = 0; i < prompts.length; i += 1) {
    const prompt = prompts[i];
    const entry = createPromptRow(prompt);
    rowMap.set(prompt.id, entry);
    frag.appendChild(entry.row);
  }
  els.promptList.replaceChildren(frag);
}

function setOpenMenu(nextId) {
  if (state.openMenuId === nextId) return;
  if (state.openMenuId) {
    const prev = rowMap.get(state.openMenuId);
    if (prev) {
      prev.menu.classList.remove("open");
      prev.menu.hidden = true;
    }
  }
  state.openMenuId = nextId;
  if (nextId) {
    const next = rowMap.get(nextId);
    if (next) {
      next.menu.classList.add("open");
      next.menu.hidden = false;
    }
  }
}

function setSelectedPrompt(nextId) {
  if (state.selectedId === nextId) return;
  if (state.selectedId) {
    rowMap.get(state.selectedId)?.row.classList.remove("selected");
  }
  state.selectedId = nextId;
  if (nextId) {
    rowMap.get(nextId)?.row.classList.add("selected");
  }
}

function renderEditor() {
  const prompt = getSelected();
  const hasPrompt = Boolean(prompt);
  els.form.hidden = !hasPrompt;
  if (!prompt) return;
  els.title.value = prompt.title;
  els.category.value = prompt.category;
  els.content.value = prompt.content;
}

function renderAll(forceList = false) {
  renderCategories();
  renderList(forceList);
  if (state.view === "editor") {
    renderEditor();
  }
  els.listView.hidden = state.view !== "list";
  els.editorPane.hidden = state.view !== "editor";
  els.emptyState.hidden = state.prompts.length > 0;
}

function showToast(message, kind = "normal") {
  window.clearTimeout(state.toastTimer);
  els.toast.textContent = message;
  els.toast.style.background = kind === "error" ? "#43272c" : "#20383a";
  els.toast.style.borderColor = kind === "error" ? "#70424a" : "#3b5660";
  els.toast.classList.add("visible");
  state.toastTimer = window.setTimeout(() => els.toast.classList.remove("visible"), 2600);
}

function syncEditorToState() {
  const prompt = getSelected();
  if (!prompt) return;
  prompt.title = els.title.value.trim() || "未命名提示词";
  prompt.category = els.category.value.trim() || "未分类";
  prompt.content = els.content.value;
  prompt.updatedAt = Date.now();
}

async function getActiveTab() {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function insertIntoPage(text) {
  const isEditable = (element) => {
    if (!element) return false;
    if (element.matches?.("textarea, input:not([type]), input[type='text'], input[type='search']")) return true;
    return element.isContentEditable || element.matches?.("[contenteditable='true']");
  };
  const visible = (element) => element && Boolean(element.getClientRects?.().length) && isEditable(element);

  let target = visible(document.activeElement) ? document.activeElement : null;
  if (!target) {
    const selectors = [
      "#prompt-textarea",
      "div.ProseMirror[contenteditable='true']",
      "rich-textarea [contenteditable='true']",
      "textarea[placeholder*='Message'], textarea[placeholder*='消息']",
      "textarea[placeholder*='prompt'], textarea[placeholder*='Prompt']",
      "[contenteditable='true']",
      "textarea"
    ];
    for (let i = 0; i < selectors.length; i += 1) {
      const candidate = document.querySelector(selectors[i]);
      if (visible(candidate)) {
        target = candidate;
        break;
      }
    }
  }
  if (!target) return { ok: false, reason: "未找到可编辑的网页大模型输入框" };

  target.focus();
  const existing = (target.value ?? target.innerText ?? target.textContent ?? "").trim();
  const next = existing ? `${existing}\n\n${text}` : text;
  if ("value" in target && !target.isContentEditable) {
    const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter ? setter.call(target, next) : (target.value = next);
    target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  } else {
    target.textContent = next;
    target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  }
  return { ok: true, label: target.getAttribute("aria-label") || target.getAttribute("placeholder") || "输入框" };
}

async function performInsert(text) {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) throw new Error("没有找到当前网页");
    const results = await api.scripting.executeScript({ target: { tabId: tab.id }, func: insertIntoPage, args: [text] });
    const result = results?.[0]?.result;
    if (!result?.ok) throw new Error(result?.reason || "没有找到可编辑的输入框");
    showToast(`已插入当前网页的${result.label}`);
  } catch (error) {
    showToast(`插入失败：${error.message || "请先打开网页大模型页面"}`, "error");
  }
}

async function copyPromptText(text) {
  if (!text) {
    showToast("内容为空", "error");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast("已复制");
  } catch (error) {
    showToast(`复制失败：${error.message || "浏览器未授权剪贴板"}`, "error");
  }
}

function openEditor(promptId, focusTitle = false) {
  state.selectedId = promptId;
  state.view = "editor";
  setOpenMenu(null);
  renderAll();
  if (focusTitle) {
    els.title.focus();
    els.title.select();
  }
}

function closeEditor() {
  state.view = "list";
  setOpenMenu(null);
  renderAll();
}

async function deletePrompt(promptId) {
  const prompt = state.prompts.find((item) => item.id === promptId);
  if (!prompt || !window.confirm(`确定删除“${prompt.title}”吗？`)) return;
  const index = state.prompts.findIndex((item) => item.id === prompt.id);
  state.prompts.splice(index, 1);
  state.selectedId = state.prompts[Math.max(0, index - 1)]?.id || state.prompts[0]?.id || null;
  state.openMenuId = null;
  await persist();
  renderAll(true);
  showToast("已删除");
}

$("newPrompt").addEventListener("click", createPrompt);
$("emptyNewPrompt").addEventListener("click", createPrompt);
$("backToList").addEventListener("click", closeEditor);

els.categoryFilter.addEventListener("click", (event) => {
  const button = event.target.closest("[data-category]");
  if (!button) return;
  setActiveCategoryTab(button.dataset.category);
  state.view = "list";
  setOpenMenu(null);
  renderList();
  els.listView.hidden = false;
  els.editorPane.hidden = true;
});

els.promptList.addEventListener("click", async (event) => {
  const menuButton = event.target.closest("[data-menu-id]");
  if (menuButton) {
    const promptId = menuButton.dataset.menuId;
    setOpenMenu(state.openMenuId === promptId ? null : promptId);
    return;
  }

  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    const promptId = actionButton.dataset.actionId;
    if (actionButton.dataset.action === "edit") openEditor(promptId);
    if (actionButton.dataset.action === "delete") await deletePrompt(promptId);
    return;
  }

  const item = event.target.closest("[data-id]");
  if (!item) return;
  const prompt = state.prompts.find((entry) => entry.id === item.dataset.id);
  if (!prompt) return;
  setSelectedPrompt(item.dataset.id);
  setOpenMenu(null);
  await copyPromptText(prompt.content);
});

document.addEventListener("click", (event) => {
  if (state.openMenuId && !event.target.closest(".prompt-row")) {
    setOpenMenu(null);
  }
});

async function saveEditor(event) {
  event.preventDefault();
  if (!getSelected()) {
    showToast("没有可保存的提示词", "error");
    return;
  }
  syncEditorToState();
  try {
    await persist();
    state.category = "全部";
    state.view = "list";
    state.openMenuId = null;
    renderAll(true);
    showToast("已保存");
  } catch (error) {
    showToast(`保存失败：${error.message || "浏览器存储不可用"}`, "error");
  }
}

els.form.addEventListener("submit", saveEditor);

$("insertPrompt").addEventListener("click", () => {
  syncEditorToState();
  performInsert(els.content.value);
});

$("copyPrompt").addEventListener("click", () => {
  syncEditorToState();
  copyPromptText(els.content.value);
});

async function createPrompt() {
  const now = Date.now();
  const prompt = normalizePrompt({
    id: uid(),
    title: "未命名提示词",
    category: "未分类",
    content: "",
    createdAt: now,
    updatedAt: now
  });
  state.prompts.unshift(prompt);
  state.selectedId = prompt.id;
  state.category = "全部";
  state.view = "editor";
  try {
    await persist();
    renderAll(true);
    els.title.focus();
    els.title.select();
  } catch (error) {
    state.prompts = state.prompts.filter((item) => item.id !== prompt.id);
    state.selectedId = state.prompts[0]?.id || null;
    state.view = "list";
    renderAll(true);
    showToast(`新建失败：${error.message || "浏览器存储不可用"}`, "error");
  }
}

loadData();
