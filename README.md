# Portable Notes

本地优先的便携式笔记工具，支持 Markdown、KaTeX 数学公式、TXT/MD 文件以及 PWA 安装。

## 两种使用方式

### 单文件离线版

直接打开 `portable-notes.html` 单文件，即可离线使用，无需 Python、Node 或其他资源。开发者运行 `npm run build` 后，文件位于 `dist/standalone/portable-notes.html`，可单独复制给使用者。

浏览器需允许该本地文件使用 IndexedDB；不同浏览器对 `file://` 数据的存储和隔离方式可能不同。此方式不能注册 Service Worker，也没有 PWA 安装入口。

### GitHub Pages / PWA

已部署的 GitHub Pages 版本保留原入口、PWA 安装与离线缓存。在浏览器地址栏出现安装图标时，或点击应用内 `INSTALL`，可按浏览器提示安装。PWA 需要 HTTPS 或 localhost。

## 数据迁移

笔记数据保存在浏览器 IndexedDB 中，**不会写入单文件 HTML**。Pages、localhost 与本地文件可能使用不同的数据范围。切换使用方式时，先在原位置通过工具栏导出 JSON 备份，再在目标位置导入，并核对笔记、图片和集合。保留原数据及备份直到核对完成；清理浏览器数据前也应先备份。

## TXT 和 Markdown

- 工具栏“文件夹”按钮：打开 `.txt` 或 `.md` 文件并创建一条笔记。
- 主“+”按钮和 `Ctrl/Cmd+N` 默认新建 Markdown；“+”右侧菜单可显式新建 Markdown 或 TXT。
- TXT 笔记保持纯文本模式，不提供 Markdown 预览。
- 工具栏“向下箭头”按钮：按当前笔记格式保存；Chromium 优先使用系统保存窗口，其他环境使用浏览器下载。
- 工具栏“复制”按钮：复制当前笔记的完整原始文本。
- 工具栏“指南针”按钮或 `F2`：从全部笔记中随机漫游一篇；有多篇时不会停留在当前篇，适合回顾和发现旧笔记。
- JSON 备份包含笔记、图片和集合；建议定期备份。新版仍可导入没有集合信息的旧备份。

## 集合

集合是应用内用于整理笔记的逻辑文件夹，不会在磁盘上创建真实目录。

- 左侧 `COLLECTIONS` 区域的“+”按钮用于创建集合。
- 集合支持展开/折叠、重命名和删除，并显示其中的笔记数量。
- 编辑器顶部的集合选择框可把当前笔记移入其他集合或移到 `UNCATEGORIZED`（未分类）。
- 新建集合后，在该集合上下文中创建的 Markdown/TXT 会自动归入该集合。
- 桌面端还可以把左侧笔记拖到目标集合。
- 删除集合不会删除其中的笔记；这些笔记会安全地移动到“未分类”。
- 集合目前只支持一层，每条笔记最多属于一个集合。

## Markdown 与数学公式

Markdown 笔记可在 `EDIT` 和 `PREVIEW` 之间切换。

行内公式：

```markdown
质能方程 $E=mc^2$。
```

块级公式：

```markdown
$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$
```

Markdown HTML 会经过 DOMPurify 清洗；脚本、事件属性和危险链接不会执行。

## 开发与验证

安装依赖并生成两种产物：

```bash
npm install
npm run build
```

- `src/index.html`、`src/styles.css`、`src/app.js` 与 `src/` 下的模型模块是源码；`assets/` 保存随应用使用的库、字体和图标。
- `dist/standalone/portable-notes.html` 是自包含离线版。
- `dist/pages/` 是 GitHub Pages/PWA 产物；其内部入口路径与旧版保持一致。
- 构建会删除并重建上述两个产物目录；请勿在其中保存手工文件。

运行全部测试：

```bash
npm run test:all
```

测试包括模块、产物以及 Chrome/Chromium 端到端验证；可通过 `CHROME_PATH` 指定浏览器。浏览器测试自动启动仅供测试的临时本机服务，无需单独启动服务器。单文件测试会将 HTML 复制到空目录，断网验证编辑、公式和备份迁移。

## 部署到 GitHub Pages

`.github/workflows/pages.yml` 在推送到 `main` 或手动触发时安装依赖、构建和测试；通过后发布 `dist/pages/`，并上传名为 `portable-notes-standalone` 的单文件构建产物。仓库的 Pages 设置应选择 GitHub Actions。站点内的 `portable-notes.html`、Manifest 和 Service Worker 路径保持原样。

GitHub Pages 与本地文件或 localhost 的数据不会自动互通；需要迁移时使用 JSON 备份。
