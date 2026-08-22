# Portable Notes

本地优先的便携式笔记工具，支持 Markdown、KaTeX 数学公式、TXT/MD 文件以及 PWA 安装。

## 推荐启动方式

Windows 用户双击：

```text
启动便携式笔记工具.bat
```

或在项目目录运行：

```bash
python start_notes.py
```

启动器固定监听：

```text
http://127.0.0.1:8765/portable-notes.html
```

它只监听本机回环地址，不会把服务暴露到局域网。固定端口用于保持 IndexedDB、Service Worker 与已安装 PWA 的 Origin 不变。服务器采用运行时白名单，只提供页面、Manifest、Service Worker 和 `assets/`，不会提供测试、依赖清单或 Python 源码。

若不希望自动打开浏览器：

```bash
python start_notes.py --no-browser
```

## 安装为应用

1. 用 Python 启动器打开页面。
2. 等待浏览器地址栏出现安装图标，或点击工具栏的 `INSTALL`。
3. 完成安装后，可从开始菜单或桌面启动。

PWA 安装需要 localhost 或 HTTPS。直接双击 HTML 仍可使用基础编辑、预览和本地文件功能，但不能注册 Service Worker，也不会出现 PWA 安装入口。

## TXT 和 Markdown

- 工具栏“文件夹”按钮：打开 `.txt` 或 `.md` 文件并创建一条笔记。
- 新建笔记默认格式为 Markdown。
- TXT 笔记保持纯文本模式，不提供 Markdown 预览。
- 工具栏“向下箭头”按钮：按当前笔记格式保存；Chromium 优先使用系统保存窗口，其他环境使用浏览器下载。
- 原来的 JSON 按钮现在用于“备份全部数据”，建议定期备份。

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

## 数据说明

- 笔记保存在当前浏览器 Origin 对应的 IndexedDB 中。
- `file://`、`http://127.0.0.1:8765` 和其他端口属于不同 Origin，数据不会自动互通。
- 清理浏览器站点数据或卸载前，请先导出 JSON 全量备份。
- `portable-notes.original.html` 是升级前原始页面备份。

## 开发与验证

安装依赖：

```bash
npm install
```

源码模块修改后重新生成兼容 `file://` 的浏览器包：

```bash
npm run build
```

运行全部测试前，先在另一个终端启动服务：

```bash
python start_notes.py --no-browser
```

然后运行：

```bash
npm run test:all
```

测试覆盖：

- 旧数据兼容与 Markdown 默认格式；
- TXT/MD 文件识别、文件名清洗与导出；
- Markdown XSS 清洗和 KaTeX 公式；
- Python 服务回环绑定、MIME、运行时白名单与目录列表禁用；
- TXT 导入/下载、恶意备份、保存竞态、直接打开 HTML、移动端布局、Service Worker 和离线重载。

## 部署到 GitHub Pages

项目已包含 `.github/workflows/pages.yml`。每次推送到 `main` 时，GitHub Actions 会：

1. 安装 Node.js 22 和 Python 3.11；
2. 生成只含运行时文件的 `dist/`；
3. 运行单元测试、Python 服务测试和 Chrome 端到端测试；
4. 仅在测试全部通过后部署 GitHub Pages。

首次创建 GitHub 仓库后，在仓库网页打开：

```text
Settings → Pages → Build and deployment → Source → GitHub Actions
```

然后推送：

```bash
git remote add origin https://github.com/<用户名>/<仓库名>.git
git push -u origin main
```

发布地址通常是：

```text
https://<用户名>.github.io/<仓库名>/
```

本地与 GitHub Pages 是不同 Origin，IndexedDB 数据不会自动迁移。上线前请在本地导出 JSON 备份，再在 Pages 版本中导入。

### 本地验证 Pages 产物

```bash
npm run build
npm run test:dist
```

构建产物位于 `dist/`，并且不会包含 `node_modules`、测试、源码或 Python 服务文件。
