# LeafBook

[下载安装包](https://github.com/Car1sK/leafbook/releases) · [English](README.en.md) · [使用说明](docs/guide.md) · [版本记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md)

**本地优先的分支式 AI 学习书本**——按章节推进主线、在接缝随时分叉、划词追问归入右侧知识树，正文引文直达 PDF 原页或 PPTX 幻灯片。

*界面为简体中文；首次启动内置离线示例，无需配置密钥即可体验。*

![打开 PDF 原页核对题目、处理存疑小测、再回到知识树查看旁支追问](docs/media/study-book.gif)

## 核心特性

- **分支式对话与知识树**
  - **主线章节**：按目录和小节顺序展开讲解，保持清晰的阅读位置，不因中途追问打乱主线。
  - **接缝分叉**：可在任意小节接缝处点击「从此分叉」拉出平行主线，按不同思路继续推演，原主线完整保留。
  - **旁支概念叶**：划词或随时提问会自动归入右侧知识树的旁支叶，支持叶内多轮追问、继续下钻子分支以及单轮重新生成与历史版本切换。旁支问答独立留在概念叶中，不打断正文阅读，也不会把整段长讨论塞回主线；续讲下一节主线时，仅轻度参考上一节尚未标“已掌握”的疑问标题（最多 5 条）及已掌握的概念名，以调整举例角度并避免重复。
- **本地资料与原件对照**　每本书最多可添加 300 份 PDF、PPTX、Markdown、网页或代码讲义。点击正文引文（如 `S2 · p.2`）即可在侧栏查看对应的 PDF 原页或 PPTX 幻灯片。旧课件可在侧栏补选原件。
- **小测独立求解与分歧拦截**：新生成的小测先独立求解核对，题干答案与解析存在分歧时自动标为「答案存疑，暂不判分」并展示冲突，支持对照原页「手动确认答案」或单题「重出此题」，历史版本与作答记录完整保留。
- **四个学习入口**
  - **深学**：按章规划提纲并逐节展开，结合旁支追问、复述检验与间隔复习，适合系统学习新主题。
  - **复习**　按考纲、样卷与讲义归纳题型。默认从零基础讲起，先读懂原题，再看每一步为什么这样做，最后给出卷面答案。左栏可对照考点，备考期间暂停长期复习排期。
  - **速查**：针对具体问题一次讲清，按需手动触发「核对出处与推导」。
  - **伴学**　粘贴项目对话、导入文本或按会话 ID 预览本机 Codex 的问答。自己选择要分析的片段，结合原话学会权衡方案、理解原理或核实验收依据。记录单独保存在项目里。
- **讲题与图解**　从会改变解法的条件讲起。选中文字点「画图讲」，或看正文里的坐标图、无刻度示意图、对照表和流程图。[讲题方法与提示词](docs/teaching.md)。
- **版本更新**　在应用内查看 GitHub 正式版提醒，选官方或第三方镜像下载，核对文件后手动安装。可在设置里关闭自动检查。[下载和更新说明](docs/guide.md#检查更新)。
- **公式、隔离图解与简洁外观**：正文、小测与复习卡原生渲染 LaTeX 数学公式；结构示意图在隔离环境中绘制；内置**暖白 / 深色 / 纯白**三套外观。

选材与核对实现细节见[复习选材设计](specs/exam-review.md)与[小测与讲解核对](specs/answer-quality.md)。

## 界面预览

| [暖白 · 原页对照](docs/media/folio.png) | [深色 · 知识树与存疑小测](docs/media/obsidian.png) | [纯白 · 旁支多轮追问](docs/media/swiss.png) |
|---|---|---|
| ![暖白外观：左侧考点与章节，中间对照二分边界，右侧并排显示 PDF 原题第 2 页](docs/media/folio.png) | ![深色外观：存疑小测暂停判分并展开分歧，右侧显示本章知识树与 4 片概念叶](docs/media/obsidian.png) | ![纯白外观：概念叶内多轮追问、回答版本切换与子分支入口](docs/media/swiss.png) |

## 快速开始

### 下载安装

在 [Releases](https://github.com/Car1sK/leafbook/releases) 中展开 **Assets**，选择适合本机的安装包。安装版自带运行环境，首次打开即可离线阅读示例书。

| 系统 | 下载文件 | 启动 |
|---|---|---|
| Windows 64 位 | `Windows-x64-Setup.exe` | 安装后在开始菜单打开 LeafBook |
| macOS（Apple 芯片和 Intel） | `macOS-universal.pkg` | 在「应用程序」打开 LeafBook |
| Ubuntu、Debian | `amd64.deb` 或 `arm64.deb` | 从应用菜单打开 LeafBook |
| Fedora 等 RPM 发行版 | `x86_64.rpm` 或 `aarch64.rpm` | 从应用菜单打开 LeafBook |

启动后会在默认浏览器打开本机书架。Windows 和 Linux 使用期间请保留终端窗口。安装版的书库在用户目录，使用旧书库前请先看[迁移说明](docs/guide.md#更新与换电脑)。本版 Windows 安装包未做发布者签名，macOS 安装包未经开发者签名和 Apple 公证。系统可能提示或阻止运行，也可按下文从源码启动。

### 从源码启动

需要 [Node.js 24](https://nodejs.org/)（自带 npm）。克隆本仓库或点击 **Code → Download ZIP** 解压至可写目录。

- **Windows**：双击解压目录中的 `start.cmd`，首次启动会自动安装依赖、构建并打开应用（网络中断后再次双击可续装）。
- **macOS / Linux（或 Windows 命令行）**：在项目根目录运行：

```sh
npm ci --no-audit --no-fund
npm run build
npm start
```

首次构建完成后，后续启动只需执行 `npm start`，在浏览器打开 [http://127.0.0.1:4310](http://127.0.0.1:4310)（端口被占用时使用终端输出的地址）。

> Windows 与 macOS 支持全部功能；Linux 支持离线阅读与免密本机 Ollama，暂不支持持久化保存加密 API Key 及账号登录。版本升级与迁移前请先退出应用并备份整个 `data` 目录，详见[更新与换电脑](docs/guide.md#更新与换电脑)。

### 免密钥体验内置示例

1. 首次启动后，书架默认包含《数据结构期中复习（示例）》，随书附带 [S1 期中范围说明](examples/bounds/scope.pdf) 与 [S2 二分查找例题](examples/bounds/practice.pdf) 两份 PDF 原件。（已有书库可通过「打开示例书」添加。）
2. 打开第一章「二分边界」，点击正文中的 `S2 · p.2` 在右侧直接核对原题第 2 页。
3. 展开小测中的「查看分歧与原解析」，使用「手动确认答案」选择 B 并切回上一版查看原题；切换右侧「知识树」，点开「相等时往哪找？」查看旁支多轮追问。

### 模型配置

在右上角设置中选择模型通道：

- **OpenAI 兼容接口（API Key）**：填写基础地址（如 `https://api.openai.com/v1`，也兼容直接粘贴 `/chat/completions` 完整地址）、API Key 与模型名，支持「拉取模型列表」点选。
- **本机 Ollama（免密钥）**：启动本机 Ollama 后选择「本地 Ollama」预设并选取已下载模型；模型推理本身不出本机。

建议先点击「测试连接」，通过后再点击「保存并启用」。使用在线模型或搜索服务时，测试连接、生成与核对都会消耗对应服务额度。

### 可选的 ChatGPT 账号登录

Windows 和 macOS 用户在符合上游[非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)的前提下，可单独安装公开分发的登录组件：

LeafBook 0.4.0 沿用 0.3.4 登录组件。已能正常登录的用户无需重装。

1. 在设置中选择「ChatGPT 账号登录」，点击「下载组件」前往公开组件仓库 [Car1sK/sign-in-chatgpt-leafbook](https://github.com/Car1sK/sign-in-chatgpt-leafbook)。
2. 在文件页点击 **Download raw file** 下载 `sign-in-chatgpt-leafbook-0.3.4.sb-login`（请勿使用 `Ctrl+S` 保存网页）。
3. 返回设置点击「选择文件并安装」，本地校验通过后即可切换至 ChatGPT 完成授权。

使用源码版时，也可在项目根目录运行 `npm run enable:chatgpt` 并重启应用。停用与详细说明见[使用说明 · 可选的 ChatGPT 登录](docs/guide.md#可选的-chatgpt-登录)。

## 数据与隐私

- **本地存储**（[不同系统的书库位置](docs/guide.md#数据位置)）中的书本、笔记、知识树与全文索引保存在 `data/study-book.db`，上传的 PDF 和 PPTX 原件分别去重保存在 `data/pdf-originals/` 和 `data/pptx-originals/`，原文件不会发送给模型。单书最多 300 份个人资料（单份 PDF/PPTX 上限 30 MiB、PDF 最多 3,000 页，文本/Markdown 上限 10 MiB；纯扫描件需先做 OCR）。
- **在线模型外发范围**：使用在线模型时，长资料按相关片段检索发送，但书内较短资料或勾选代码在单次预算内可能**整份**附带，生成目录时也会发送各份资料摘要。其他书的划词与错题不会自动带出（仅在旁支提问时手动「引用其他书」选取概念名才会附带）。
- **本机 Ollama 与联网检索独立**：选择本机 Ollama 时，模型推理本身不出本机；「自动匹配公开资料」与「为本章补充公开资料」默认关闭且相互独立，手动开启或点击后仍会按需用书名（单章补充含章名）联网查询公开资料。外部图片默认不加载，需逐张点击加载。
- **凭据保护**：API Key 与搜索密钥通过 Windows DPAPI 或 macOS 钥匙串加密保存，并绑定对应服务地址，切换接口地址不会误发旧密钥。
- **导出与核对说明**：单书 JSON 导出包含提取原文与笔记（不含 PDF 或 PPTX 原件），导出时自动清理本机路径与临时授权参数；**导出单书 JSON 或分享笔记前，请自行核对正文、笔记与提取原文中是否包含不愿外传的个人内容**。完整备份请退出应用后复制整个 `data` 目录。模型核对仍可能漏错，复杂公式与关键结论请以原页为准。

## 开源许可与相关文档

- LeafBook 主程序与内置示例基于 [MIT 许可](LICENSE)开源；第三方依赖、字体与解码器许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
- 可选的 [ChatGPT 登录组件](https://github.com/Car1sK/sign-in-chatgpt-leafbook)在独立公开仓库维护，适用上游[非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)；克隆或构建主程序不会安装该组件。
- [使用说明](docs/guide.md) · [路线图](ROADMAP.md) · [版本记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md)
