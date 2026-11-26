# 交付验收用例

需求定义见 [交付与数据需求](../requirements/delivery.md)。以下为可重复执行的用例；每次实际结果应在对应任务记录或 CI 中保存。

| 用例 | 对应需求 | 条件与预期 | 自动验证入口 |
|---|---|---|---|
| A1 单文件 | D1、D4 | 构建后单文件目录只有一个 HTML；复制到空目录、断网打开，页面和内联公式字体可用。 | `tests/pages-build.test.mjs`、`tests/standalone.e2e.mjs` |
| A2 PWA 兼容 | D2、D4 | Pages 子路径包含原入口及 PWA 资源；注册 Service Worker 后可离线重载。模拟旧版 Service Worker 更新后笔记保留，仍能离线重载。 | `tests/pages-build.test.mjs`、`tests/pages.e2e.mjs` |
| A3 备份迁移 | D1–D3 | 在本机 PWA 来源导出含集合、正文、图片的 JSON；单文件断网导入并重开，再导回 PWA 来源，内容与归属保持。 | `tests/standalone.e2e.mjs` |
| A4 旧功能回归 | D1–D5 | 模型、产物及浏览器回归通过，包括旧数据库升级、备份兼容、保存竞态、移动端模式切换。 | `npm run test:all`；测试服务自动启动，见 README。 |

自动化结果不等同于已验证真实 GitHub Pages 发布、所有浏览器或所有终端设备。
