# LeafBook

[Download installers](https://github.com/Car1sK/leafbook/releases) · [简体中文](README.md) · [User Guide (ZH)](docs/guide.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**A local-first, branching AI study book app** — move through chapters on a steady trunk, fork parallel paths at section seams, organize side follow-ups in a right-hand knowledge tree, and jump straight to PDF pages or PowerPoint slides from inline citations.

*The app interface is in Simplified Chinese. A built-in sample book is included for offline use with no API key required.*

![Open the cited PDF page, resolve a disputed quiz, and revisit side-branch follow-ups in the knowledge tree](docs/media/study-book.gif)

## Key features

- **Source coverage and retrieval**. Check which PDF pages or slides contain searchable text. LeafBook reads visible diagrams locally when it has the original file. Selected text, including text recognized from images, may be sent to the model you choose. Verify numerical labels against the original. Find material across languages and retry gaps in an exam topic before drafting. Open a grouped citation to choose a verified page. A failed check on one topic can leave a readable draft alongside the previous version.

- **Cross-language study**. Ask about sources in other languages and specify a separate language for exam answers. LeafBook searches your original question locally. A lesson or follow-up may use one extra request to the selected model to rephrase the question or topic in the source languages. This may consume provider credits. Citations take you to the original material. Local search never calls a model service.

- **Branching conversations & knowledge tree**
  - **Structured chapters:** lessons progress chapter by chapter and section by section so reading order stays clear across long study sessions.
  - **Seam forking:** fork a parallel trunk at any section seam to pursue an alternative line of reasoning while keeping the original path intact.
  - **Side concept leaves:** highlighting text or asking ad-hoc questions creates concept leaves in the right-hand knowledge tree, supporting multi-turn follow-ups, nested sub-branches, single-turn regeneration, and answer version history. Side threads stay inside their leaf instead of interrupting the chapter or dumping back into the main text; when generating the next trunk section, LeafBook only takes a light reference to up to five unmastered question titles and mastered concept names from the previous section to tune examples and avoid repetition.
- **Local sources and citations** · Each book supports up to 300 PDF, PPTX, Markdown, web, or code sources. Click an inline citation such as `S2 · p.2` to open the cited PDF page or PowerPoint slide in the sidebar. For older imports, select the original file there to enable previews.
- **Independent quiz verification:** newly generated quizzes are solved independently before grading; when the answer key and explanation conflict, grading pauses automatically so you can inspect the source, confirm the answer manually, or regenerate that single question while preserving previous versions and attempts.
- **Four ways to learn**
  - **Deep Study:** plans a chapter outline and unfolds section by section with side Q&A, recall checks, and spaced repetition.
  - **Exam Review** · Groups problems by how to solve them. Each lesson assumes no prior knowledge, explains the problem and why the method works, then shows what to write on the exam. Track coverage in the sidebar. Long-term review pauses during exam prep.
  - **Quick Lookup:** answers focused questions in one pass, with on-demand source and derivation checks.
  - **Learn by Doing** · Paste a project discussion, import a text file or preview a local Codex thread by ID. Select the messages for the model to analyze. Each insight links a decision to the relevant quote and suggests a concrete check. Project history stays separate from books.
- **Visual explanations** · Lessons can include interactive line plots, qualitative sketches, comparison tables and flowcharts. Select a passage and choose **画图讲** to ask for a diagram.
- **Release notices** · The app periodically checks GitHub for stable releases. Turn this off in Settings. Choose GitHub or the optional third-party mirror gh-proxy.com to download an installer. LeafBook checks the size and SHA-256 provided by GitHub before offering the file for manual installation.
- **Math, isolated diagrams & clean themes:** LaTeX rendering across lessons, quizzes, and review cards; structural diagrams rendered in an isolated sandbox; three built-in appearances (**Warm Light**, **Dark**, and **Pure White**).

See the [exam review design](specs/exam-review.md) and [answer verification notes](specs/answer-quality.md) (in Chinese) for implementation details.

## Screenshots

| [Warm Light · Original PDF side-by-side](docs/media/folio.png) | [Dark · Knowledge tree & quiz check](docs/media/obsidian.png) | [Pure White · Multi-turn side branch](docs/media/swiss.png) |
|---|---|---|
| ![Warm Light: exam scope on the left, boundary comparison in the middle, original practice PDF page 2 on the right](docs/media/folio.png) | ![Dark: disputed quiz paused before grading with the chapter knowledge tree and four concept leaves on the right](docs/media/obsidian.png) | ![Pure White: multi-turn follow-up inside a side concept leaf with answer versions and sub-branching](docs/media/swiss.png) |

## Quick start

### Install LeafBook

Open [Releases](https://github.com/Car1sK/leafbook/releases) and expand **Assets**. The installers include Node.js and an offline example book.

| System | Choose the file ending in | Launch from |
|---|---|---|
| Windows 64-bit | `Windows-x64-Setup.exe` | Start menu |
| macOS, Apple silicon or Intel | `macOS-universal.pkg` | Applications |
| Debian or Ubuntu | `amd64.deb` or `arm64.deb` | Applications menu |
| Fedora and other RPM systems | `x86_64.rpm` or `aarch64.rpm` | Applications menu |

LeafBook opens the local bookshelf in your default browser. On Windows and Linux, keep the terminal open during use. The Windows package has no publisher signature. The macOS installer has no Developer ID signature or Apple notarization. If the system blocks installation, use the source instructions below.

Installed copies keep the library under `%LOCALAPPDATA%\LeafBook\data` on Windows, `~/Library/Application Support/LeafBook/data` on macOS and `$XDG_DATA_HOME/leafbook/data` (normally `~/.local/share/leafbook/data`) on Linux. Close LeafBook and back up this folder before updating. When migrating from source, copy your entire `data` folder there **before first launch**. Never overwrite another library.

### Run from source

Requires [Node.js 24](https://nodejs.org/) with npm. Clone this repository or select **Code → Download ZIP** and extract it to a writable folder.

- **Windows:** double-click `start.cmd` in the extracted folder. First launch installs dependencies, builds the app, and starts it (if interrupted, double-click again once online).
- **macOS / Linux (or Windows terminal):** run from the project root:

```sh
npm ci --no-audit --no-fund
npm run build
npm start
```

Version 0.5.0 installers bundle a local multilingual retrieval model. From source, run `npm run prepare:semantic` once after building, then restart LeafBook. The download is about 135 MB. The optional `-- --mirror` argument selects a third-party mirror. Both paths verify the same pinned files. Keyword and heading search work without the model. Local indexing keeps material on your computer. Generating a lesson may send the selected excerpts to your configured provider.

After the first build, use `npm start` for daily launches and open [http://127.0.0.1:4310](http://127.0.0.1:4310) (or the address printed in the terminal if the port is busy).

> Windows and macOS support all features. Linux supports offline reading and keyless local Ollama; persistent encrypted API key storage and ChatGPT sign-in require Windows or macOS. Before upgrading or moving folders, close the app and back up the entire `data` folder (see [Update & migration guide](docs/guide.md#更新与换电脑), in Chinese).

### Try the built-in sample (no API key needed)

1. A fresh library opens with **数据结构期中复习（示例）** on the shelf, bundled with [scope.pdf](examples/bounds/scope.pdf) and [practice.pdf](examples/bounds/practice.pdf). (Existing libraries can add it via **打开示例书**.)
2. Open chapter 1 (**二分边界**) and click `S2 · p.2` to inspect page 2 of the original practice PDF side by side.
3. Expand **查看分歧与原解析** on the disputed quiz, select **手动确认答案** with option B, and step back one version to inspect the original. Switch the right pane to **知识树** and open **相等时往哪找？** to browse a multi-turn side branch.

### Model configuration

Open settings in the upper right and choose a provider:

- **OpenAI-compatible API (API key):** enter a base URL (such as `https://api.openai.com/v1`, or paste a full `/chat/completions` endpoint), API key, and model name (or click **拉取模型列表** to select one).
- **Local Ollama (no key required):** start Ollama locally, select the **本地 Ollama** preset, and pick an installed model. Model inference itself stays on your computer.

Use **测试连接** to verify the setup, then click **保存并启用**. When using remote model or search providers, testing connections, generation, and verification all consume provider credits.

### Optional ChatGPT sign-in

On Windows and macOS, for eligible use under the upstream [noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE), you can install the separately distributed sign-in component:

1. In settings, choose **ChatGPT 账号登录** and click **下载组件** to open the public component repository [Car1sK/sign-in-chatgpt-leafbook](https://github.com/Car1sK/sign-in-chatgpt-leafbook).
2. LeafBook 0.5.0 uses the 0.3.4 component. If sign-in already works, skip this installation. Otherwise, click **Download raw file** to save `sign-in-chatgpt-leafbook-0.3.4.sb-login` (do not save the web page with `Ctrl+S`).
3. Return to settings and click **选择文件并安装**. Once local checksum verification passes, switch to ChatGPT and authorize in your browser.

For a source checkout, you can also run `npm run enable:chatgpt` (or `npm run enable:chatgpt -- <path>`) and restart the app, or `npm run disable:chatgpt` to disable it without removing saved accounts or books.

## Data & privacy

- **Local storage:** books, notes, knowledge trees, and full-text indexes are stored in `data/study-book.db`. LeafBook deduplicates PDFs in `data/pdf-originals/` and slides in `data/pptx-originals/`. It never sends these files to models. Each book accepts up to 300 personal sources (30 MiB and 3,000 pages per PDF, 30 MiB per PPTX, 10 MiB per text/Markdown file; run OCR on image-only scans first).
- **Remote model outbound scope:** long sources are searched and sent as relevant excerpts, while shorter sources in the book or selected code files may be sent **in full** within the request budget, and outline generation also sends source summaries. Highlights and quiz mistakes from other books are never attached automatically unless you explicitly select concept names from another book for a single side question.
- **Local Ollama vs. web lookup:** with local Ollama, model inference never leaves your computer. Optional web lookup (**自动匹配公开资料** and **为本章补充公开资料**) is off by default and configured independently; if enabled or clicked, LeafBook sends the book title (plus the chapter title for chapter supplements) to query public sources. Remote images in answers only load when clicked.
- **Credential protection:** API and search keys are encrypted via Windows DPAPI or macOS Keychain and bound to their service URL so switching endpoints never sends an old key to a new host.
- **Exports & verification limits:** single-book JSON exports include extracted text and notes (excluding PDF and PPTX files) and strip local paths and temporary URL parameters. **Before exporting a book JSON or sharing notes, review the lessons, notes, and extracted source text for personal content you do not want to share.** For a full backup including PDF and PPTX originals, close the app and copy the entire `data` folder. Automated checks can still miss errors — verify complex math and key passages against the original page.

## License & docs

- LeafBook's core application and bundled examples are open-sourced under the [MIT license](LICENSE). Third-party dependencies, fonts, and decoders are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The optional [ChatGPT sign-in component](https://github.com/Car1sK/sign-in-chatgpt-leafbook) is maintained in a separate public repository under an upstream [noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE). Cloning or building LeafBook does not install it.
- [User Guide (ZH)](docs/guide.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
