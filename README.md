# Portable Notes

本地优先的便携式笔记工具，支持 Markdown、KaTeX 数学公式、TXT/MD 文件以及 PWA 安装。

## 两种使用方式

### 单文件离线版

直接打开 `portable-notes.html` 单文件，即可离线使用，无需 Python、Node 或其他资源。开发者运行 `npm run build` 后，文件位于 `dist/standalone/portable-notes.html`，可单独复制给使用者。

浏览器需允许该本地文件使用 IndexedDB；不同浏览器对 `file://` 数据的存储和隔离方式可能不同。此方式不能注册 Service Worker，也没有 PWA 安装入口。

### GitHub Pages / PWA

已部署的 GitHub Pages 版本保留原入口、PWA 安装与离线缓存。在浏览器地址栏出现安装图标时，或点击应用内 `INSTALL`，可按浏览器提示安装。PWA 需要 HTTPS 或 localhost。

## 数据迁移

笔记数据保存在浏览器 IndexedDB 中，**不会写入单文件 HTML**。Pages、localhost 与本地文件可能使用不同的数据范围。切换使用方式时，先在原位置通过文档列表列的操作按钮导出 JSON 备份，再在目标位置导入，并核对笔记、图片和集合。保留原数据及备份直到核对完成；清理浏览器数据前也应先备份。

## TXT 和 Markdown

- 将单个 `.txt`、`.md` 或 `.markdown` 文件拖入页面，可在只读临时标签中预览；Markdown 可在渲染和原文之间切换。单文件上限 64 MiB。
- 临时预览不进入笔记库或 JSON 备份，刷新后不保留；点击“保存为笔记”可在当前集合创建可编辑副本，原文件不受影响。
- 主“+”按钮和 `Ctrl/Cmd+N` 默认新建 Markdown；“+”右侧菜单可显式新建 Markdown 或 TXT。
- TXT 笔记保持纯文本模式，不提供 Markdown 预览。
- 工具栏“向下箭头”按钮：按当前笔记格式保存；Chromium 优先使用系统保存窗口，其他环境使用浏览器下载。
- 工具栏“复制”按钮：复制当前笔记的完整原始文本。
- 文档列表列的“指南针”按钮或 `F2`：从全部笔记中随机漫游一篇；有多篇时不会停留在当前篇，适合回顾和发现旧笔记。
- 文档列表列提供 JSON 备份导入和导出；备份包含笔记、图片和集合，建议定期备份。新版仍可导入没有集合信息的旧备份。

## HTML 独立文档库

文档列表操作区的“HTML 库”提供独立的 HTML 文档管理：新建、源码编辑、搜索、运行预览、删除和导出。也可拖入或选择单个 `.html` / `.htm` 文件，先以只读临时文档查看；点击“保存为 HTML 文档”后才写入文档库。临时文档不会进入备份，刷新后不恢复。

预览在隔离 iframe 中运行脚本，可加载远程 CDN 或调用允许跨域的 API；页面可以联网，外部依赖不会自动离线缓存。源码保存在本地，预览不会改写源码；导出 `.html` 不包含页面运行数据。常见 `localStorage` 用法映射到当前 HTML 文档的持久数据，`sessionStorage` 仅在当前应用会话中保留；异步保存完成以界面状态为准。IndexedDB、Cookie、Cache Storage、OPFS、Service Worker 等其他原生存储暂不支持。兼容层与完整浏览器存储并不完全相同，页面行为还受到浏览器和跨域策略影响。

JSON 版本 5 备份包含 HTML 源码与持久页面数据，相同 HTML ID 在导入时由备份覆盖；旧版应用不能正确恢复这些 HTML 项。备份可能包含页面填写的数据或凭据。详细限制、并发保护与待验收项见 [HTML 独立文档库需求](docs/requirements/html-library.md)。

## 集合与文档列表

集合是应用内的逻辑分组，不会在磁盘上创建目录。左侧第一列选择“全部文档”“未分类”或某个集合，第二列展示该范围中的文档；点击集合只切换列表，不会关闭正在编辑的文档。搜索和置顶 / 图片筛选作用于当前范围。

- `COLLECTIONS` 旁的“+”用于创建集合。集合支持重命名和删除；删除集合会将其中的文档移到未分类。
- 拖动集合左侧手柄可以排序；手柄获得焦点后也可用上下方向键调整。新集合追加到末尾，重命名不改变位置。
- 新建文档归入当前集合；从“全部文档”新建时归入未分类。桌面端可将文档拖到目标集合，也可用编辑器顶部的集合选择框移动。
- 集合目前只支持一层，每篇文档最多属于一个集合。排序包含在 JSON 备份中；导入时保留现有集合的相对顺序，新集合按备份顺序追加。
- 手机使用左上角菜单打开导航，选择集合后进入文档列表，使用返回按钮切回集合列表。

## 文档标签

点击文档会在编辑器上方打开标签；再次点击已打开文档会切换到已有标签。关闭标签不会删除文档。标签右键或 `⋯` 菜单提供关闭其他未固定标签、关闭全部未固定标签；正式笔记标签还可固定或选择颜色。固定标签排在前面，与文档列表中的“置顶”互不影响。同一区域内的标签可拖动调整顺序。

标签颜色保存为文档元数据，包含在 JSON 备份中。打开的正式笔记标签、顺序、固定状态和当前标签保存在当前浏览器工作区，刷新后恢复，但不随 JSON 备份迁移。临时文件预览不会恢复。同一站点同时打开多个浏览器页面时，工作区状态以最后一次保存为准。旧版备份没有颜色或顺序时使用默认颜色和兼容排序。切换、关闭前会处理待保存编辑；保存失败时保留当前内容并提示。后台标签保存失败会显示红色标记，可切回该标签后使用 Ctrl/Cmd+S 重试。

## 正文图片

在可编辑的 Markdown 笔记正文中粘贴 PNG、JPEG、GIF、WebP 或 AVIF 图片，图片插入光标位置，即时编辑和阅读模式会显示图片。源码、复制、Markdown 导出和 JSON 备份均包含 Base64 图片数据；因此文件会变大，第三方 Markdown 阅读器的支持情况可能不同。单张图片上限 20 MiB，插入后的笔记正文上限为 60 × 1024 × 1024 个 UTF-16 代码单元；JSON 备份上限 100 MiB，超限时不能导出或导入。表格和代码块内请先将光标移到正文再粘贴。读取期间若编辑位置发生变化，插入会取消并提示重新粘贴。TXT 和拖入图片不支持此操作。旧附件不显示或迁移。

## Markdown 与数学公式

正式 Markdown 笔记默认使用“即时编辑”，也可切换到“源码”和只读“阅读”。在即时编辑正文中右键选择“新建表格…”，指定行列，第一行作为表头。点击常见表格的单元格可直接输入，右键单元格可增删行列或调整该列对齐。底部“编辑操作 ⋯”可通过触屏或键盘打开当前光标处的菜单，在源码模式也可以从这里新建表格。

把多行多列的表格数据粘贴到已有表格时，从当前单元格开始填充并按需扩展；粘贴到正文时自动建表，第一行作为表头。当前版本拒绝合并单元格和超限的剪贴板表格；部分复杂单元格在网格内显示 Markdown 原文，不能安全映射的表格保留源码供编辑。即时视图支持常见行内和块级公式，点击公式或聚焦后按 Enter 可编辑源码；普通纯文本表格单元格中的公式也可这样编辑。复杂嵌套公式及其他未支持的 Markdown 语法仍可在源码和阅读模式中查看。已知限制和待验收事项见[即时编辑需求记录](docs/requirements/markdown-live-edit.md)。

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

针对已确认的 Markdown 即时编辑、表格和矩阵粘贴需求，单独运行：

```bash
npm run build
npm run test:live-edit
```

该测试调用构建后的正式应用，使用隔离浏览器存储、构造的剪贴板数据及一份真实 LibreOffice macOS 测试样本，不要求安装 Excel，也不等同于真实 Excel、中文输入法或移动设备验收。用例也由 `npm run test:e2e` 和 `npm run test:all` 自动发现。现有 Pages 工作流运行 `test:all`；本地测试通过不代表远端 CI 已运行。测试不依赖 `.scratch/` 中的原型。

当前优先验证 macOS Safari，Windows Edge 和 Linux 实测待环境具备后进行。在 Windows 上运行 Chromium 类浏览器测试时会优先查找常见位置的 Edge；也可在 PowerShell 显式指定浏览器后运行：

```powershell
$env:CHROME_PATH = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
npm ci
npm run build
npm run test:live-edit
```

指定的 `CHROME_PATH` 不存在时测试会报错，不会自动换成其他浏览器。Safari 不使用 Chromium 驱动；现有 Safari 实际交互验证不能推断 Windows 或 Excel 的结果。

macOS Safari 的真实剪贴板手动验证可使用单独的新端口和临时测试数据：

1. 构建后用 `python3 -m http.server 43978 --bind 127.0.0.1 --directory dist/pages` 启动本机服务，在 Safari 打开 `http://127.0.0.1:43978/portable-notes.html`。若端口已被占用，请换用其他空闲端口。
2. 在 LibreOffice Calc 或待验收的 Excel 新建临时工作簿，填写两行两列，例如第一行 `Name`、`Value`，第二行 `1`、`A|B`，复制整个区域。
3. 在新建 Markdown 的即时编辑正文粘贴，确认自动建表、行列与显示值一致，且未误加图片附件。再从第一行正文单元格粘贴相同区域，确认按行列填充并按需扩展。
4. 在单元格输入一个字符，切换源码和阅读模式并刷新，检查内容仍然一致。结束后停止本机服务。不要使用含真实数据的工作簿执行此检查。

LibreOffice 的成功结果只代表实际使用的 LibreOffice、操作系统和浏览器组合；Microsoft Excel、其他浏览器和平台需要分别验收。

## 部署到 GitHub Pages

`.github/workflows/pages.yml` 在推送到 `main` 或手动触发时安装依赖、构建和测试；通过后发布 `dist/pages/`，并上传名为 `portable-notes-standalone` 的单文件构建产物。仓库的 Pages 设置应选择 GitHub Actions。站点内的 `portable-notes.html`、Manifest 和 Service Worker 路径保持原样。

GitHub Pages 与本地文件或 localhost 的数据不会自动互通；需要迁移时使用 JSON 备份。
