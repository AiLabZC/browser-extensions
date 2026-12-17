# 浏览器插件仓库协作规范

## 目标浏览器

本仓库所有自研浏览器扩展默认加载并运行在用户的 **`ego lite`**（`com.citrolabs.ego.lite`，`Default` profile）浏览器中。

## 扩展交付完成标准

每次新建扩展或修改现有扩展代码后，Agent 必须亲自完成以下全部环节并验证通过后再向用户汇报（不要把手动加载或调试步骤留给用户）：

1. **构建与安装**：若扩展包含构建或原生宿主安装流程（见 [README.md](./README.md)），先执行对应构建/安装脚本并确认产物就绪。
2. **加载或重载扩展**：在 `ego lite` 的 `chrome://extensions` 中完成首次加载（「加载已解压的扩展程序」）或重载（刷新对应扩展卡片），确认扩展处于启用状态且无报错、无错误徽章。
3. **固定工具栏图标**：若扩展带有工具栏弹窗图标（`action`），在 `ego lite` 工具栏的扩展菜单中将其固定到工具栏；若浏览器原生界面未暴露固定按钮，向用户明确说明实际观察结果。
4. **真实浏览器冒烟测试与收尾**：在 `ego lite` 中打开扩展页面或弹窗（例如 `chrome-extension://<id>/popup.html`）核对实际渲染、Service Worker 通信及核心交互正常，确认无误后通过 `task.finish({ keep: [] })` 关闭临时测试标签页，保持浏览器整洁。
5. **同步仓库索引**：新增扩展时更新根目录 [README.md](./README.md) 的目录索引表。

## 自动化操作路径

- **页面内操作与 `chrome.developerPrivate` 管理**：使用 `ego-browser`（遵循 `~/.agents/skills/ego-browser/SKILL.md`，单次任务复用同一个 TaskSpace，结束时调用 `task.finish({ keep: [] })`）打开 `chrome://extensions` 并执行：
  - 状态与报错检查：`chrome.developerPrivate.getExtensionsInfo()`（核对 `state === "ENABLED"`、`manifestErrors`、`runtimeErrors` 与 `pinnedToToolbar`）。
  - 已有扩展无感重载：`chrome.developerPrivate.reload(extensionId, { failQuietly: false })`。
  - 固定工具栏图标：`chrome.developerPrivate.updateExtensionConfiguration({ extensionId, pinnedToToolbar: true })`。
  - 真实渲染冒烟测试：打开 `chrome-extension://<id>/popup.html` 验证 DOM、Service Worker 通信与核心交互。
- **首次加载的原生目录选择弹窗（`NSOpenPanel`）**：在 `chrome://extensions` 触发 `#loadUnpacked` 后，使用 `cua-driver`（目标应用 `com.citrolabs.ego.lite`）在原生长窗口中选择扩展源码目录；若浏览器位于其他桌面 Space 需要临时切到前台操作，在 `finally` 块中恢复用户原前台窗口并调用 `end_session` 清理会话。
- **保持配置完整性**：始终通过浏览器正规界面与 `chrome.developerPrivate` API 加载与管理扩展，不直接修改浏览器 `Preferences` / `Secure Preferences` 文件。
