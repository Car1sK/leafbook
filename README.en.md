# LeafBook

**Ask a side question without losing your place.**

LeafBook is an open-source study app for your PDFs, slides and notes. Pick a sentence, explore it in a separate conversation, then return to the section you were reading.

[**Download**](#install-leafbook) · [Quick quiz](#quick-quiz) · [Guide](docs/guide.en.md) · [简体中文](README.md)

**The app and sample lessons are in Simplified Chinese.** Use the [English walkthrough](docs/guide.en.md#follow-the-sample) to follow along.

![An example of opening a side question in binary search, returning to the chapter and checking the original PDF](docs/media/side-question.en.gif)

[Enlarge the demo](docs/media/side-question.en.gif) · Read saved conversations offline. [Connect a model](#model-configuration) to ask new questions.

## Quick quiz

Add one more 4 to the example. What's the first index with a value **greater than 4**? Start at zero.

`[1, 3, 4, 4, 4, 9]`

**A** · 2　　**B** · 5　　**C** · 9

<details>
<summary><strong>Check your answer</strong></summary>

**B is correct.** Skip all three 4s at indices 2, 3 and 4. The first larger value is 9. Its index has moved from 4 to **5**.

Change “greater than” to “at least” and the first 4 counts. The answer becomes **2**.

[Read the original exercise on page 2](examples/bounds/practice.pdf) · [See the follow-up conversation](docs/media/swiss.png)

</details>

### When the answer key disagrees

The original exercise has just two 4s, so the answer is index 4. The sample quiz deliberately pairs a wrong key with the correct explanation. LeafBook pauses grading. Open `S2 · p.2` to check the exercise, confirm your answer and revisit the previous version. LeafBook also solves new quiz questions independently to check them. It can still miss mistakes.

![The sample quiz shows the conflicting key and explanation and pauses grading](docs/media/quiz-conflict.png)

[View the source beside the lesson](docs/media/folio.png) · [Watch the full sample](docs/media/study-book.gif)

## Ways to study

- **Explore a detour.** Select text to ask about it. Revisit the conversation in the knowledge tree (知识树) or follow another question inside it. To try a different solution, start a parallel path between sections (从此分叉). The original path stays available.
- **Prepare for an exam.** Exam Review (复习) groups problems from syllabi, past papers and slides by how to solve them. Ask in Chinese about an English handout, choose the language for your exam answer and open citations at the relevant PDF page or PowerPoint slide.
- **Work through a course.** Deep Study (深学) covers one section at a time with diagrams, recall checks and spaced review. For a single question, use Quick Lookup (速查).
- **Learn from a project.** Learn by Doing (伴学) uses selected turns from a project discussion to explain a decision in context.

<details>
<summary>See the three reading themes</summary>

**Warm light · Original exercise beside the lesson**

![Warm light theme with a PDF beside the lesson](docs/media/folio.png)

**Dark · Checking a disputed answer**

![Dark theme with the quiz and knowledge tree](docs/media/obsidian.png)

**Pure white · Following a side question**

![Multiple turns in a side conversation](docs/media/swiss.png)

</details>

## Quick start

### Install LeafBook

[Version 0.5.0](https://github.com/Car1sK/leafbook/releases/tag/v0.5.0) · [Checksums](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/SHA256SUMS.txt) · [All releases](https://github.com/Car1sK/leafbook/releases)

- **Windows** [x64 installer](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-Windows-x64-Setup.exe) · Open LeafBook from Start.
- **macOS** [Apple silicon and Intel](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-macOS-universal.pkg) · Open it from Applications.
- **Ubuntu / Debian** [amd64](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-Linux-amd64.deb) · [arm64](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-Linux-arm64.deb)
- **Fedora / RPM** [x86_64](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-Linux-x86_64.rpm) · [aarch64](https://github.com/Car1sK/leafbook/releases/download/v0.5.0/LeafBook-0.5.0-Linux-aarch64.rpm)

The Windows and macOS installers are unsigned. The Mac package is also unnotarized. If installation is blocked, you can [run from source](#run-from-source). Linux supports offline reading and local Ollama. Encrypted API key storage and account sign-in require Windows or macOS.

LeafBook opens a local bookshelf in your browser. Keep the terminal open on Windows and Linux. Before updating or moving your library, quit the app and [back up the entire data folder](docs/guide.en.md#back-up-or-move-your-library).

### Try the built-in sample (no API key needed)

1. Open the sample book (数据结构期中复习（示例）) and its first chapter (二分边界). In an existing library, choose **打开示例书** to add it.
2. In the knowledge tree (知识树), open **相等时往哪找？** (“Which way do we go on a match?”). Read the saved exchange and select **返回章节** to return.
3. Select `S2 · p.2` to see page 2. Expand **查看分歧与原解析** to inspect the mismatch. Choose **手动确认答案**, select B and click **确认选 B**, then revisit the previous version.

### Model configuration

In Settings, choose local Ollama (本地 Ollama) with an installed model. On Windows or macOS you can also enter an OpenAI-compatible endpoint, API key and model name. Test the connection (测试连接), then save and enable it (保存并启用). Remote providers may charge for connection tests, generation and verification.

[Connect a model and add your own PDF](docs/guide.en.md#study-your-own-material)

### Run from source

[Build with Node.js 24](docs/guide.en.md#run-from-source) · [Set up local semantic search](docs/guide.en.md#local-search)

### Optional ChatGPT sign-in

[Install the separate component](docs/guide.en.md#optional-chatgpt-sign-in) on Windows or macOS for eligible noncommercial use. The sample and local Ollama work without it.

## Data & privacy

- Your library, notes, index and original files stay on your computer. LeafBook does not send original PDF or PowerPoint files to models. Review extracted text and notes before sharing an export.
- A remote model may receive relevant text, including text recognized in diagrams, and source summaries for outlines. **Short sources or selected code may be sent in full.** Cross-book references share only the concept names you select for that question. They exclude the other book’s highlights, quiz questions and answers.
- Local Ollama runs inference on your device. Optional web lookup is off by default. Enabling it can send book or chapter titles to external services. [See data flow and storage locations](docs/guide.en.md#data-and-network-access).

## Help and contributions

[Report an issue or suggest a change](https://github.com/Car1sK/leafbook/issues/new/choose) · [Report security issues privately](SECURITY.md#private-reporting) · [Contribute](CONTRIBUTING.md#for-contributors) · [Release notes](https://github.com/Car1sK/leafbook/releases/latest) · [Roadmap](ROADMAP.md)

The app and examples use the [MIT license](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md). The optional [ChatGPT sign-in component](https://github.com/Car1sK/sign-in-chatgpt-leafbook) is distributed separately under an [upstream noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE). Building LeafBook does not install it.
