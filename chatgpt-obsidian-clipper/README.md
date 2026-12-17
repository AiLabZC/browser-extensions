# ChatGPT / Gemini → Obsidian 选区复制（Ego Lite）

这是 `ChatGPT / Gemini → Obsidian 选区复制` 的 Ego Lite/Chromium 扩展。
- `0.2.0` 新增对 Google Gemini（`https://gemini.google.com/*`）的适配：支持 `data-math`/`.math-inline`/`.math-block` 公式、`<code-block>` 语言提取与装饰栏过滤、无 `innerHTML` 的 Trusted Types CSP 兼容、表格/列表/引用/多行代码块内部局部选区还原、表格前后自动保留空行以适配 Obsidian 渲染，以及自动过滤词汇问号角标、表格操作栏、追问建议与屏幕阅读器标题。
- `0.1.8` 修复了在 ChatGPT 对话中复制选区时，误将整个对话区域识别为公式的问题。

## 使用方式

在 `chatgpt.com`、`chat.openai.com` 或 `gemini.google.com` 中选中文字，点击页面选区旁出现的“复制到 Obsidian”，然后在 Obsidian 笔记中粘贴。

## 权限范围

- `clipboardWrite`：把转换后的 Markdown 写入剪贴板。
- 仅在 `https://chatgpt.com/*`、`https://chat.openai.com/*` 和 `https://gemini.google.com/*` 加载内容脚本。
- 扩展代码没有网络请求。

## 在 Ego Lite 中加载

1. 解压此文件夹（如果使用 zip 包）。
2. 在 Ego Lite 打开 `chrome://extensions` 并启用“开发者模式”。
3. 点击“加载未打包的扩展程序”，选择本文件夹。
4. 重新加载已打开的 ChatGPT 页面。

## 验证

在浏览器中打开 `tests/regression.html`，页面会自动运行选区复制测试。测试使用模拟剪贴板，不会改变系统剪贴板。
