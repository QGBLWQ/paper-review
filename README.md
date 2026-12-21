# Paper Review

轻量级本地 PDF 论文审阅工具，专为 **人类作者 ↔ AI 编程助手（Antigravity / Claude Code / Codex）** 双向审稿协作设计。

- **零复制粘贴**：直接在 PDF 页面上划词高亮或框选图表/公式留评注，AI 通过 CLI 直接读取、修改 `.tex` 源码、回复并标记已解决。
- **双向审阅**：AI 审稿后可将意见直接写回旁挂 JSON，自动高亮定位到 PDF 对应句段，支持评注讨论串回复。
- **编译不丢评注**：所有评注保存在同目录 `<paper>.review.json` 中，LaTeX 重编译 PDF 不会清空批注；内置 SSE 文件监听，PDF 重编译或 AI 写入评注时自动热重载。
- **SyncTeX 双向定位**：若同目录存在 `.synctex.gz`，自动完成 `PDF 坐标 ↔ .tex 文件行号` 互查；无 SyncTeX 的普通 PDF 也支持按选中文本自动匹配高亮。
- **极简零打包**：仅依赖 `pdfjs-dist`（支持离线与中文字体渲染），后端全用 Node.js 原生标准库。

## 快速开始

需要 Node.js >= 18（LaTeX 双向定位需本机 PATH 中有 `synctex`，如 MiKTeX / TeX Live）。

```bash
git clone https://github.com/QGBLWQ/paper-review.git
cd paper-review
npm install
```

### 启动方式

- **Windows（独立应用窗口）**：双击 `PaperReview.bat`，或把任意 `.pdf` 文件直接拖到 `PaperReview.bat` 上。
- **跨平台（浏览器）**：
  ```bash
  npm start
  # 打开 http://127.0.0.1:3917
  ```
- 可通过环境变量自定义目录浏览快捷入口，例如：
  ```powershell
  $env:PAPER_REVIEW_ROOTS = "E:\papers;D:\docs"
  ```

## AI 助手集成（CLI & Skill）

内置零依赖 CLI [review-cli.mjs](./review-cli.mjs)，供 AI 助手直接读写评注：

```bash
# 查看未解决评注
node review-cli.mjs list "/path/to/paper.pdf" --status open

# AI 添加审稿评注（支持 SyncTeX 定位和文本匹配双重锚定）
node review-cli.mjs add "/path/to/paper.pdf" --author ai --tag issue --page 2 --tex "main.tex:142" --quote "exact phrase" --body "修改建议"

# AI 回复并标记为已解决
node review-cli.mjs reply "/path/to/paper.pdf" c_1234abcd --body "已修改 main.tex L142" --resolve --author ai
```

仓库内附带可直接复用的 Agent Skill 模板：[skills/pdf-review/SKILL.md](./skills/pdf-review/SKILL.md)。

## 快捷键

- `T`：划词评注模式
- `A`：框选区域模式（图表 / 公式 / 排版）
- `Ctrl + Enter`：提交评注或回复
- `Esc`：取消当前输入 / 退出框选模式

## 自检

```bash
npm test
```

## License

MIT
