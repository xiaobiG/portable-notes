# Portable Notes 项目概览

Portable Notes 是本地优先的浏览器笔记工具，支持 Markdown/TXT、数学公式、图片、集合和 JSON 备份。使用方法见 [README](../../README.md)。本页描述当前实现与构建边界，产品要求和验证方法分别见 [交付需求](../requirements/delivery.md) 与 [验收用例](../acceptance/delivery.md)。

## 源码与产物

| 位置 | 职责 |
|---|---|
| [src/index.html](../../src/index.html) | 页面模板，构建时插入应用样式和交互脚本。 |
| [src/styles.css](../../src/styles.css) | 应用样式。 |
| [src/app.js](../../src/app.js) | 界面、事件、状态、IndexedDB 和备份编排。 |
| [src/note-model.js](../../src/note-model.js)、[src/collection-model.js](../../src/collection-model.js) | 笔记与集合的归一化及纯模型逻辑。 |
| [src/file-io.js](../../src/file-io.js)、[src/markdown.js](../../src/markdown.js) | 文本导入导出及 Markdown/KaTeX 渲染。 |
| [assets/](../../assets/) | 本地第三方库、KaTeX 字体和图标。 |
| [scripts/build-pages.mjs](../../scripts/build-pages.mjs) | 从同一份源码生成 `dist/pages/` 和 `dist/standalone/portable-notes.html`；会重建这两个输出目录。 |
| [sw.js](../../sw.js)、[manifest.webmanifest](../../manifest.webmanifest) | Pages 的 PWA 缓存、安装信息和入口。 |
| [tests/](../../tests/) | 模型、服务、构建与浏览器测试。 |
| [.github/workflows/pages.yml](../../.github/workflows/pages.yml) | 构建和验证后发布 `dist/pages/`。 |

单文件产物内联脚本、样式、图标和 KaTeX woff2 字体，无需其他文件；直接以 `file://` 打开时不注册 Service Worker。Pages 产物保留原站点路径及 PWA 结构。两种产物由相同模板、应用代码和模型生成；单文件不是数据备份。

## 数据与使用边界

- 浏览器 IndexedDB 的 `portable-notes-db`（版本 2）使用 `notes` 和 `collections` 两个 object store。编辑使用延迟保存；删除集合时在一个事务内解除笔记引用并删除集合。
- 标签颜色保存在笔记数据中并随 JSON 备份；打开标签及固定顺序等工作区状态保存在当前 Origin 的 localStorage 中，不随备份迁移。集合顺序保存在集合数据中。
- 笔记内容和图片存于浏览器，不会写回 HTML。Pages、localhost、不同端口和本地文件可能使用不同的数据范围；用 JSON 备份迁移并核对内容，不应假设自动同步。
- Pages 的 Service Worker 对导航优先使用网络，失败回退缓存；同源资源优先使用缓存。更新资源时应考虑缓存版本与旧客户端升级。

## 构建与测试

`npm run build` 生成两种产物；测试入口为 `npm run test:all`，自动启动测试用回环服务，需准备 Chrome/Chromium。环境、迁移操作、部署及目录清理警告见 [README](../../README.md)。
