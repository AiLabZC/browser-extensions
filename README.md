# 浏览器插件源码仓库

统一存放所有自研浏览器扩展（Manifest V3）的源码与打包产物。

## 目录索引

| 目录 | 扩展名称 | 说明 | 浏览器加载路径 |
|---|---|---|---|
| [ego-hub/](./ego-hub) | **Ego Hub — 极简桌面新标签页** | 手机桌面式新标签页，支持网格拖拽排序、文件夹合并/展开、右键与拖拽缩放及高清图标抓取 | `ego-hub/dist`（修改源码后运行 `cd ego-hub && npm run build`） |
| [ego-centered-search/](./ego-centered-search) | **Ego 居中搜索栏**（v1.7.0） | `⌥Space` / `Alt+Space` 呼出原生 macOS 毛玻璃悬浮搜索栏（Obsidian 主题风格），支持实时搜索候选、算式求值、历史直达、ChatGPT 自动发送与对话预览 | `~/Library/Application Support/Ego Centered Search/extension`（安装脚本：`cd ego-centered-search && python3 scripts/build.py && python3 scripts/install-host.py`） |
| [chatgpt-obsidian-clipper/](./chatgpt-obsidian-clipper) | **ChatGPT / Gemini → Obsidian 选区复制**（v0.2.0） | 将 ChatGPT 与 Google Gemini 网页选区内容转换为 Obsidian Markdown 并复制到剪贴板 | `chatgpt-obsidian-clipper`（直接加载目录） |
| [prompt-manager/](./prompt-manager) | **网页大模型提示词管理器**（v0.1.1） | 在浏览器中管理并一键插入常用提示词，适配 ChatGPT、Claude、Gemini、DeepSeek 等 | `prompt-manager`（直接加载目录） |
| [campus-switcher/](./campus-switcher) | **校园网切换**（v1.0.0） | 在 ZCXY-JXQ 校园网门户快速保存并切换多个认证账号 | `campus-switcher`（直接加载目录） |
| [ego-tabs/](./ego-tabs) | **Ego Tabs — 标签减负与自动归档**（v1.1.0） | 休眠安全的空闲自动归档、同站标签自动聚类、单新标签页去重、重复/同域一键减负、任务会话收拢与键盘直达搜索面板 | `ego-tabs`（直接加载目录） |
| [boss-jd-copier/](./boss-jd-copier) | **BOSS直聘 JD 一键复制**（v1.0.0） | 一键复制 BOSS直聘双栏/详情页职位 JD，自动解码加密薪资、去除隐藏水印与禁止选中限制，支持 Markdown / 纯文本 / 仅描述 / AI 简历匹配模板与复制历史 | `boss-jd-copier`（直接加载目录） |

## 备注
- **Ego 居中搜索栏** 实际运行的扩展与原生宿主二进制安装于 `~/Library/Application Support/Ego Centered Search/`（及 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.egolite.centered_search.json`），迁移或编辑本仓库源码不会影响当前已安装版本。
