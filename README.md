# LeafBook

**把你的资料，变成一本可以追问的书。**

LeafBook 是一款开源的 AI 学习工具。导入 PDF、课件、试卷照片或笔记，按章节学习。读到不懂的一句，把问题放在旁支里慢慢问，弄明白了再回到原来的段落。

[**开始使用**](#快速开始) · [先试一道题](#先试一道题) · [使用指南](docs/guide.md) · [English](README.en.md)

![选中「跳过所有相等项」提问，再追问回答中的 9。返回章节时，原句仍在眼前，两次追问都留在知识树里。](docs/media/side-question.gif)

[放大演示](docs/media/side-question.gif) · 演示已略去等待时间。示例可离线阅读，提新问题或生成新课需要[配置模型](#模型配置)。

## 先试一道题

给示例再加一个 4。下标从 0 开始，第一个**严格大于 4** 的数在哪个位置？

`[1, 3, 4, 4, 4, 9]`

**A** · 2　　**B** · 5　　**C** · 9

<details>
<summary><strong>想好再展开，看答案和讲解</strong></summary>

选 **B，下标 5**。下标 2、3、4 上的三个 4 都要跳过。第一个更大的数仍是 9，多插入一个 4 后，它的下标从 4 变成了 5。

只改一个条件，答案就变了。如果问的是「第一个**不小于** 4 的数」，遇到相等就得保留，答案是下标 **2**。

[对照英文原题第 2 页](examples/bounds/practice.pdf) · [看看旁支里的下一问](docs/media/swiss.png)

</details>

### 如果答案和解析对不上呢？

回到只有两个 4 的原题，正确下标是 4。示例小测故意把答案标成 A，解析却指向 B。复习档会标出分歧。点 `S2 · p.2` 查看原题，切到「深学」后可以手动确认答案，再回看旧版。新生成的小测也会独立求解核对，仍可能漏错。

![示例题暂停判分，展开后可对照答案和原解析](docs/media/quiz-conflict.png)

想练英文读题，可以打开新版离线示例的第二章。先看「读题要点」，点一下就能对照原句。复习档直接显示解法。想练习时切到「深学」，再点题干里的 `half-open interval`，先选出它对右端点的限制，再判断哪些位置能排除。读题步骤不计分，随时可以直接作答。[了解分步读题](docs/guide.md#分步读题)

[查看原页对照](docs/media/folio.png) · [观看完整示例](docs/media/study-book.gif)

## 按自己的思路学

- **一个概念没听懂**　选中文字提问，在知识树里继续问、另开子问题。想换一种解法，就在小节之间点「从此分叉」，原来的学习路线仍然保留。[了解分支与追问](docs/guide.md#阅读和追问)
- **要准备一门考试**　把考纲、样卷和讲义放进「复习」。用中文问英文试卷「讲 S2 第 3 页第 4 题」，再问「第二问怎么算？」。也可以只看原题，点击引文核对原页。[按卷名、页码和题号提问](docs/guide.md#资料检索与核对)
- **要系统学一门课**　用「深学」逐节推进，结合图解、复述和间隔复习。只有一个疑问，用「速查」直接问。
- **想让 AI 更懂你的需求**　伴学的「发现」对照双方原话，给出可复制的纠偏指令。「拓展」可以从对话或你勾选的 Agent 记忆里，找出工作中还能交给 AI 的事。[了解伴学](docs/guide.md#边做边学)

<details>
<summary>查看三种阅读外观</summary>

**暖白 · 对照讲义原页**

![暖白主题下正文与 PDF 原题并排](docs/media/folio.png)

**深色 · 核对小测分歧**

![深色主题下的小测与知识树](docs/media/obsidian.png)

**纯白 · 阅读旁支追问**

![纯白主题下的多轮旁支问答](docs/media/swiss.png)

</details>

## 快速开始

安装后，可在顶部地球图标或设置中切换中英文界面。每本书可单独选择讲解语言，复习时还可设置默认答卷语言。[了解语言选择](docs/guide.md#语言设置)

### 下载安装

三个平台的安装包都内置中英文示例、本地检索模型和 RapidOCR（PP-OCRv6），无需另装 Node.js。扫描版 PDF 和照片可用本机 CPU 离线识字，请对照原件核对数字和符号。Word、EPUB、Excel、CSV 和 TSV 只导入文字及章节或行号。[查看格式与大小限制](docs/guide.md#导入扫描件和其他资料)

[LeafBook 0.7.0](https://github.com/Car1sK/leafbook/releases/tag/v0.7.0) · [校验值](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/SHA256SUMS.txt) · [所有版本](https://github.com/Car1sK/leafbook/releases)

- **Windows**　[64 位安装包](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Windows-x64-Setup.exe) · 安装后从开始菜单打开。
- **macOS**　[Apple 芯片与 Intel 通用包](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-macOS-universal.pkg) · 从「应用程序」打开。
- **Ubuntu / Debian**　[amd64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-amd64.deb) · [arm64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-arm64.deb)
- **Fedora / RPM**　[x86_64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-x86_64.rpm) · [aarch64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-aarch64.rpm)

Windows 包未做发布者签名，macOS 包未经开发者签名和 Apple 公证。系统阻止安装时可[从源码启动](#从源码启动)。Linux 支持离线阅读和本机 Ollama，暂不支持加密保存 API 密钥或账号登录。

启动后，默认浏览器会打开本机书架。Windows 和 Linux 用户请保留终端窗口。升级或换电脑前先退出应用，[备份整个书库](docs/guide.md#更新与换电脑)。

### 免密钥体验内置示例

1. 打开《数据结构期中复习（示例）》的「二分边界」。已有书库可点「打开示例书」。
2. 在右侧「知识树」点「相等时往哪找？」，读完已有追问，点「返回章节」。
3. 点正文的 `S2 · p.2` 核对第 2 页。展开「查看分歧与原解析」，点「手动确认答案」选 B，点「确认选 B」，再切回上一版。

### 模型配置

在右上角设置中选择「本地 Ollama」并选取已下载的模型，或在 Windows、macOS 上填写 OpenAI 兼容服务的地址、密钥和模型名。先「测试连接」，再「保存并启用」。在线测试、生成和核对可能消耗服务额度。

[模型设置](docs/guide.md#选择模型通道) · [资料检索与核对](docs/guide.md#资料检索与核对)

### 从源码启动

<details>
<summary>Node.js 24 · 首次构建与可选模型</summary>

安装 [Node.js 24](https://nodejs.org/) 和 npm。克隆仓库或解压源码到可写目录。Windows 可双击 `start.cmd` 自动安装、构建与启动。也可在仓库根目录执行：

```sh
npm ci --no-audit --no-fund
npm run build
npm start
```

以后运行 `npm start`，打开 [本机书架](http://127.0.0.1:4310) 或终端给出的地址。安装包内含本地语义检索模型。源码版可在首次构建后运行 `npm run prepare:semantic` 下载并校验约 135 MB 的模型，重启生效。可选第三方镜像 `npm run prepare:semantic -- --mirror`。不下载也能按关键词和标题检索。

源码版默认用 Tesseract 识别扫描页和照片。要使用安装包同款模型，构建后运行 `npm run prepare:scans` 下载并校验 RapidOCR（PP-OCRv6）模型，然后重启。

</details>

### 可选的 ChatGPT 账号登录

Windows 和 macOS 用户可按[独立组件说明](docs/guide.md#可选的-chatgpt-登录)安装，仅限符合许可的非商业用途。浏览示例或连接本机 Ollama 均不需要该组件。

## 数据与隐私

- 书本、笔记、索引和原件保存在[本机书库](docs/guide.md#数据位置)。PDF、PPTX 和照片不会发给模型。分享导出文件前请检查其中的提取文本和笔记。
- 使用在线模型时，会发送相关文本（可能含扫描页、照片和图表中识别出的文字），生成目录时还会发送资料摘要。**较短资料或选中的代码可能整份发送**。跨书提问仅附带本次手选的概念名，不会附带另一本书的划词、题目或作答。
- 本机 Ollama 在你的电脑上推理。公开资料检索默认关闭，主动启用或补充资料时会用书名或书名与章名联网查询。[查看联网范围](docs/guide.md#为本章补充资料)

## 反馈与贡献

[讲题与图解](docs/teaching.md) · [复习选材设计](specs/exam-review.md) · [小测与讲解核对](specs/answer-quality.md)

[报告问题或建议](https://github.com/Car1sK/leafbook/issues/new/choose) · [私下报告安全问题](SECURITY.md#私下报告) · [参与贡献](CONTRIBUTING.md) · [路线图](ROADMAP.md) · [版本记录](CHANGELOG.md)

主程序与内置示例采用 [MIT 许可](LICENSE)。[第三方声明](THIRD_PARTY_NOTICES.md) · 可选的 [ChatGPT 登录组件](https://github.com/Car1sK/sign-in-chatgpt-leafbook) 单独分发，适用[上游非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)，不会随主程序构建安装。
