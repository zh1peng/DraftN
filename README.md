[![Draft[n] · 第 N 稿 — 本地 Markdown 论文编辑器](docs/draftn.jpg)](https://zh1peng.github.io/DraftN/)

<p align="center">
  <a href="https://zh1peng.github.io/DraftN/"><strong>产品官网</strong></a>　 · 　
  <a href="https://zh1peng.github.io/DraftN/#try">试改一句</a>　 · 　
  <a href="docs/guide.md">使用指南</a>　 · 　
  <a href="https://github.com/zh1peng/DraftN/releases">版本记录</a>　 · 　
  <a href="LICENSE">MIT 许可</a>
</p>

**Draft[n] 把一篇论文放在一个本地 Markdown 文件里。** 直接在排好版的正文上写作，点开公式修改 LaTeX，选中一句话留下批注。需要第二种写法时，让你选定的 AI 提出建议，再逐条决定是否采用。

## 下载与试写

**Windows x64**　·　[免安装包与示例](https://github.com/zh1peng/DraftN/releases/download/v1.2.1/DraftN_1.2.1_x64-portable.zip)　·　[安装包](https://github.com/zh1peng/DraftN/releases/download/v1.2.1/DraftN_1.2.1_x64-setup.exe)　·　[独立 EXE](https://github.com/zh1peng/DraftN/releases/download/v1.2.1/DraftN.exe)　·　[校验值](https://github.com/zh1peng/DraftN/releases/download/v1.2.1/SHA256SUMS.txt)

想从文件右键菜单打开稿件，请选择安装包。免安装版可直接试用。解压后打开 `DraftN.exe`，点击 **试写示例**，或按 `Ctrl+O` 打开自己的论文。写作、批注和保存均可离线完成，无需 API Key。

> 当前下载版本为 **1.2.1**，需要 WebView2。程序未签名，Windows 可能提示发布者未知。可使用 PowerShell 的 `Get-FileHash` 核对 SHA-256。

![在正文中逐条审阅建议，选择接受、忽略或换一个](docs/界面-1.2.0/润色.png)

## 试着审阅一项研究

[示例论文](examples/manuscript.md)里，重看组记住了更多细节。**能据此说重看改善了记忆吗？**

1. **看原文**　点顶部文件名，在[本篇目录](docs/界面-1.2.0/本篇目录.png)跳到 Results，核对[公式和表格](docs/界面-1.2.0/公式和表格.png)里的两组数据。
2. **留批注**　选中讨论段落，按 `Ctrl+M` 记录疑问。点[页边气泡](docs/界面-1.2.0/批注.png)可以接着上次的讨论。
3. **核对证据**　在 AI 对话中输入 `@`，引用[方法记录](examples/methods.md)和[结果表](examples/results.csv)。查看发送范围，再请模型结合分组方式检查因果措辞。

示例数据为虚构内容，截图中的建议来自本机模拟服务。在[网页上试改一句](https://zh1peng.github.io/DraftN/#try)即可体验改写和撤销，无需连接模型。

## 稿件与模型

| 操作 | 说明 |
| --- | --- |
| **保存稿件** | `Ctrl+S` 写入正文和已接受的修改。交稿时一并带走文中的相对路径图片。批注、对话与待审建议[单独保存](docs/guide.md#本地文件和恢复)。 |
| **选择模型** | [添加自己的 API](docs/guide.md#使用自己的模型)，支持 Qwen、Kimi、OpenAI、Gemini 和兼容服务。任务始终使用你指定的模型。 |
| **控制范围** | 选中文字不会触发请求。发送前核对选区、邻段、全文及附加资料。模型调用可能计费。 |

## 从源码运行

界面使用 React 和 TypeScript，CodeMirror 6 负责编辑，KaTeX 负责公式排版。桌面端使用 Tauri 2、Rust 和 SQLite 管理本地文件、凭据及审阅记录。

在 Windows x64 上准备 Node.js、Rust stable MSVC、Visual Studio C++ 构建工具、Windows SDK 和 WebView2。本机有项目目录内的 Rust 工具链时，下面第一行只对当前 PowerShell 会话生效。其他电脑可直接使用已安装的 Rust。

```powershell
. ./scripts/rust.ps1
npm ci
npm run desktop
```

先退出开发窗口，再执行以下验证和构建。桌面回归测试会自建本地开发服务器和模拟模型端点，使用临时测试目录，要求本机 1420 端口可用。

```powershell
. ./scripts/rust.ps1
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm run test:desktop
npm run release
```

生成的程序位于 `src-tauri\target\release\draftn.exe`，安装包位于同目录的 `bundle\nsis\`。本地交付目录 `release\` 不纳入 Git 版本管理。

网页使用原生 HTML、CSS 和 JavaScript。将仓库下载到本机后，双击 [website/index.html](website/index.html) 即可预览，无需启动桌面应用。

## 开源许可

Draft[n] 采用 [MIT 许可](LICENSE)。第三方组件遵循各自的许可，免安装包内附有组件清单与声明。提交问题时，请用虚构示例替换真实论文和密钥。

---

[开发文档](开发文档.md)　·　[验收记录与截图](验收记录.md)　·　[快捷键](docs/guide.md#快捷键)　·　[测试输出](docs/测试输出-1.2.0.txt)
