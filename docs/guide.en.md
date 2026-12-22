# LeafBook · English guide

[English home](../README.en.md) · [Download](../README.en.md#install-leafbook) · [中文指南](guide.md)

The current interface and sample lessons are in **Simplified Chinese**. Bold labels below match the app. You can read English sources and choose an exam answer language, but lessons, follow-ups and checks can still appear in Chinese.

## Open the bookshelf

Choose your [installer](../README.en.md#install-leafbook). On Linux use amd64 or x86_64 for Intel/AMD and arm64 or aarch64 for ARM. Launch LeafBook from your applications menu. A local service opens the bookshelf in your default browser. Keep the terminal open on Windows and Linux. On macOS, quit from the app menu.

## Follow the sample

You can read the example, open its PDFs and resolve a disputed answer without a model or an API key. The conversations are already saved. **New questions, new lessons and replacement quizzes require a model.**

1. Open **数据结构期中复习（示例）** (Data Structures Midterm). If you already have a library, select **打开示例书** (Open sample book).
2. Open **二分边界** (Binary search boundaries). The exercise compares the first position at which a value is at least 4 with the first position at which it is strictly greater than 4.
3. In **知识树** (Knowledge tree), select **相等时往哪找？** (Which way do we go on a match?). One follow-up asks what happens if the target is 9. No value exceeds 9. By the rule on page 1, return the length, 5. That is a sentinel, not an index to read.
4. Select **返回章节** (Back to chapter). Open the citation `S2 · p.2` to see the [original exercise](../examples/bounds/practice.pdf). The [exam scope](../examples/bounds/scope.pdf) is a separate document, S1.

![Walkthrough with English captions showing the side conversation, chapter and original source](media/side-question.en.gif)

### Check a disputed answer

The quiz deliberately labels option A as correct while its explanation says B. **答案存疑，暂不判分** means grading is paused. Expand **查看分歧与原解析** (View disagreement and original explanation).

- The PDF asks for an **index**, starting at zero. Both 4s fail the strict comparison. The first larger number is 9 at index 4.
- Choose **手动确认答案** (Confirm manually), select **B** and click **确认选 B**. You can answer the corrected quiz and use the version arrows to inspect the previous one.
- **重出此题** (Replace question) calls your model. You do not need that button for the walkthrough. Automated checks can miss errors, so always verify critical steps.

## Study your own material

### Connect a model

In **设置** (Settings), choose one of these paths.

- **Local Ollama** on Windows, macOS or Linux. Start Ollama and download a model first. Choose **本地 Ollama**, then **拉取模型列表** (Fetch models) and select it. No API key is needed. You still need a running model.
- **OpenAI-compatible API** on Windows or macOS. Enter the provider’s base URL, key and model name. You can also paste a full chat completions endpoint. A new endpoint needs its own credentials.

Choose **测试连接** (Test connection), then **保存并启用** (Save and enable). If a question is waiting for a model, use **打开设置** (Open settings), finish setup and retry. A connection test or generation request can use paid provider credits.

### Try one handout

1. On the bookshelf, choose **复习** (Exam Review), enter a course title and use **上传考纲 / 样卷 / 讲义 / 论文** to select a PDF. Try the [public practice sheet](../examples/bounds/practice.pdf) first if you want to avoid sharing personal material.
2. In **限定范围与要求** (Scope and requirements), try `Explain Question 1 on page 2. Give the final exam answer in English.` Choose **生成书本目录** (Generate outline). Without a syllabus, LeafBook will infer topics from your material.
3. Open a lesson and click a citation to verify the source. Select a phrase to ask about it. In a side conversation, **接着问** continues the discussion and **另开分支** starts a new one. To try an alternative route through the lesson, select **从此分叉** between sections.
4. If a page has no searchable text, run OCR on image-only scans and import the result. Check numbers and chart labels against the original. PowerPoint previews are static, so fonts and shapes can differ and embedded audio and video will not play.

Each book accepts up to 300 personal sources. Individual PDFs and PPTX files can be up to 30 MiB, with up to 3,000 pages per PDF. UTF-8 text and Markdown files can be up to 10 MiB. Convert legacy PowerPoint files to PPTX or PDF first.

For a longer course, choose **深学** (Deep Study) and **继续生成** to continue section by section. **速查** (Quick Lookup) covers a single question. **伴学** (Learn by Doing) analyzes selected turns of a project conversation. Review your selection for sensitive information before sending it.

## Run from source

Install [Node.js 24](https://nodejs.org/) and npm. Clone the repository or extract the source ZIP to a writable folder. Windows users can double-click `start.cmd` to install dependencies, build and launch. On any supported system, run these commands from the project root:

```sh
npm ci --no-audit --no-fund
npm run build
npm start
```

For subsequent launches use `npm start`. Open [the local bookshelf](http://127.0.0.1:4310) or the address printed in the terminal if the default port is busy.

### Local search

The 0.5.0 installers include a multilingual search model. For a source build, run `npm run prepare:semantic` after building, then restart LeafBook. This downloads about 135 MB. The optional `npm run prepare:semantic -- --mirror` uses a third-party mirror. Both paths check the same pinned files. Keyword and heading search still work without the model. Local search does not generate answers.

## Optional ChatGPT sign-in

On Windows and macOS, eligible users can install a separate component under the [upstream noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE). LeafBook 0.5.0 uses component 0.3.4. Skip installation if sign-in already works.

1. Choose **ChatGPT 账号登录** (ChatGPT sign-in), then **下载组件** (Download component) to open the [component repository](https://github.com/Car1sK/sign-in-chatgpt-leafbook).
2. Open `sign-in-chatgpt-leafbook-0.3.4.sb-login` and select **Download raw file**. Do not save the web page.
3. Choose **选择文件并安装** (Select file and install). After verification, choose **使用 ChatGPT 继续** (Continue with ChatGPT) and authorize in your browser.

From source, use `npm run enable:chatgpt` or `npm run enable:chatgpt -- <path>`, then restart the app. Use `npm run disable:chatgpt` to disable the component without removing books or accounts.

## Data and network access

The database, index and original PDFs and slides are stored locally. Original files are not sent to models. Remote providers may receive text extracted from them, including diagram labels, relevant passages from long sources, **entire short sources or selected code**, and source summaries during outline generation. Cross-language search may use an extra model request to rephrase a question. Cross-book references attach only the concept names you select for that one question.

Local Ollama keeps inference on your device. **自动匹配公开资料** (Find public sources) is off by default. If enabled, it uses your book title online. **为本章补充公开资料** (Find chapter sources) is a separate action that also uses the chapter title. Remote images load on request. You can turn off periodic GitHub update checks in Settings.

API and search keys are bound to the service URL and protected by Windows DPAPI or macOS Keychain. Linux supports keyless local Ollama. Do not include credentials, private coursework or library backups in [issue reports](https://github.com/Car1sK/leafbook/issues/new/choose).

## Back up or move your library

Quit LeafBook before copying the entire `data` folder. The installer and a source checkout use different libraries by default.

- **Windows** — `%LOCALAPPDATA%\LeafBook\data`
- **macOS** — `~/Library/Application Support/LeafBook/data`
- **Linux** — `~/.local/share/leafbook/data` or `$XDG_DATA_HOME/leafbook/data`
- **Source** — `data` in the project root

When migrating to a fresh installation, copy the full folder **before first launch**. Never overwrite an existing library. To combine libraries, back up both and import individual JSON exports. Reattach PDF and PPTX originals separately. JSON exports contain extracted text and notes, so review them before sharing. Reconfigure credentials on a new computer.

[Return to LeafBook](../README.en.md) · [Contribute](../CONTRIBUTING.md#for-contributors) · [Report security issues privately](../SECURITY.md#private-reporting)
