# LeafBook

**Ask a side question without losing your place.**

LeafBook is an open-source study app for your PDFs, slides, photos of exam papers and notes. Pick a sentence, explore it in a separate conversation, then return to the section you were reading.

[**Start**](#install-leafbook) · [Quick quiz](#quick-quiz) · [Guide](docs/guide.en.md) · [简体中文](README.md)

**LeafBook** supports English and Simplified Chinese, including the built-in offline sample. [Choose your languages](docs/guide.en.md#choose-your-languages).

![A reader asks why the lesson skips both 4s, then selects 9 in the answer to ask a follow-up. Both questions stay in the tree when the reader returns to the same line.](docs/media/side-question.en.gif)

[Enlarge the demo](docs/media/side-question.en.gif) · The demo skips the wait for answers. Read saved conversations offline or [connect a model](#model-configuration) to ask new questions.

## Quick quiz

Add one more 4 to the example. What's the first index with a value **greater than 4**? Start at zero.

`[1, 3, 4, 4, 4, 9]`

**A** · 2　　**B** · 5　　**C** · 9

<details>
<summary><strong>Check your answer</strong></summary>

**B is correct.** Skip all three 4s at indices 2, 3 and 4. The first larger value is 9. Its index has moved from 4 to **5**.

Change “greater than” to “at least” and the first 4 counts. The answer becomes **2**.

[Read the original exercise on page 2](examples/bounds/practice.pdf) · [See the follow-up conversation](docs/media/swiss.en.png)

</details>

### When the answer key disagrees

The original exercise has just two 4s, so the answer is index 4. The sample quiz deliberately pairs a wrong key with the correct explanation. Exam review flags the conflict. Open `S2 · p.2` to check the exercise. Switch to **Deep study** to confirm the answer and revisit the previous version. LeafBook also solves new quiz questions independently to check them. It can still miss mistakes.

![The sample quiz shows the conflicting key and explanation and pauses grading](docs/media/quiz-conflict.en.png)

In chapter 2 of the new offline sample, check the goal and constraints under **Key information**. Exam review shows the solution immediately. For guided practice, switch to **Deep study** and choose **Read in steps**. Select `half-open interval` to check which endpoint counts. Then decide which positions to rule out. The reading steps are ungraded and you can skip straight to the question. [How guided practice works](docs/guide.en.md#read-in-steps)

[View the source beside the lesson](docs/media/folio.en.png) · [Try it offline](docs/guide.en.md#follow-the-sample)

## Ways to study

- **Explore a detour.** Select text to ask about it. Revisit the conversation in the knowledge tree or follow another question inside it. To try a different solution, start a parallel path between sections. The original path stays available.
- **Prepare for an exam.** In Exam review, ask “Explain S2 page 3 Question 4”, then “Why does part b work?” You can also ask for just the original question and open its citation to check the page. [Find a question by paper, page or number](docs/guide.en.md#find-a-question).
- **Work through a course.** Deep study covers one section at a time with diagrams, recall checks and spaced review. For a single question, use Quick lookup.
- **Get more out of AI.** In [Learn by doing](docs/guide.en.md#learn-by-doing), **Discover** compares your request with the AI’s plan and gives you a prompt to correct it. **Explore** uses selected messages or agent notes to suggest another task you could delegate.

<details>
<summary>See the three reading themes</summary>

**Warm light · Original exercise beside the lesson**

![Warm light theme with a PDF beside the lesson](docs/media/folio.en.png)

**Dark · Checking a disputed answer**

![Dark theme with the quiz and knowledge tree](docs/media/obsidian.en.png)

**Pure white · Following a side question**

![Multiple turns in a side conversation](docs/media/swiss.en.png)

</details>

## Quick start

### Install LeafBook

All installers include both sample languages, local search, Node.js and RapidOCR (PP-OCRv6). Scanned PDFs and photos are read offline on your CPU. Check numbers and symbols against the original. Word, EPUB, Excel, CSV and TSV imports keep only text and chapter or row references. [File types and limits](docs/guide.en.md#import-scans-and-other-files).

To switch languages, use the globe in the top bar or open Settings.

[Version 0.7.0](https://github.com/Car1sK/leafbook/releases/tag/v0.7.0) · [Checksums](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/SHA256SUMS.txt) · [All releases](https://github.com/Car1sK/leafbook/releases)

- **Windows** [x64 installer](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Windows-x64-Setup.exe) · Open LeafBook from Start.
- **macOS** [Apple silicon and Intel](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-macOS-universal.pkg) · Open it from Applications.
- **Ubuntu / Debian** [amd64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-amd64.deb) · [arm64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-arm64.deb)
- **Fedora / RPM** [x86_64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-x86_64.rpm) · [aarch64](https://github.com/Car1sK/leafbook/releases/download/v0.7.0/LeafBook-0.7.0-Linux-aarch64.rpm)

The Windows and macOS installers are unsigned. The Mac package is also unnotarized. If installation is blocked, you can [run from source](#run-from-source). Linux supports offline reading and local Ollama. Encrypted API key storage and account sign-in require Windows or macOS.

LeafBook opens a local bookshelf in your browser. Keep the terminal open on Windows and Linux. Before updating or moving your library, quit the app and [back up the entire data folder](docs/guide.en.md#back-up-or-move-your-library).

### Try the built-in sample (no API key needed)

1. Open **Data Structures Midterm Review** and its first chapter, **Binary search boundaries**. Choose **Open sample book** on the bookshelf if you need it.
2. In **Knowledge tree**, open **Which way do we go on a match?** Read the saved conversation and select **Back to chapter**.
3. Select `S2 · p.2` to see page 2. Expand **See the conflict and original explanation**, choose **Set correct answer**, select B and click **Confirm B**. Use the version arrows to compare both answers.

### Model configuration

In Settings, choose local Ollama with an installed model. On Windows or macOS you can also enter an OpenAI-compatible endpoint, API key and model name. Select **Test connection**, then **Save and enable**. Remote providers may charge for connection tests, generation and verification.

[Connect a model and add your own PDF](docs/guide.en.md#study-your-own-material)

### Run from source

[Build with Node.js 24](docs/guide.en.md#run-from-source) · [Set up local semantic search](docs/guide.en.md#local-search)

Source builds use Tesseract by default. To use the same RapidOCR (PP-OCRv6) models as the installers, run `npm run prepare:scans` after building. This downloads and verifies the models. Restart LeafBook to use them.

### Optional ChatGPT sign-in

[Install the separate component](docs/guide.en.md#optional-chatgpt-sign-in) on Windows or macOS for eligible noncommercial use. The sample and local Ollama work without it.

## Data & privacy

- Your library, notes, index and original files stay on your computer. LeafBook does not send PDFs, PowerPoint files or photos to models. Review extracted text and notes before sharing an export.
- A remote model may receive relevant text, including text recognized in scans, photos and diagrams, and source summaries for outlines. **Short sources or selected code may be sent in full.** Cross-book references share only the concept names you select for that question. They exclude the other book’s highlights, quiz questions and answers.
- Local Ollama runs inference on your device. Optional web lookup is off by default. Enabling it can send book or chapter titles to external services. [See data flow and storage locations](docs/guide.en.md#data-and-network-access).

## Help and contributions

[Report an issue or suggest a change](https://github.com/Car1sK/leafbook/issues/new/choose) · [Report security issues privately](SECURITY.md#private-reporting) · [Contribute](CONTRIBUTING.md#for-contributors) · [Release notes](https://github.com/Car1sK/leafbook/releases/latest) · [Roadmap](ROADMAP.md)

The app and examples use the [MIT license](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md). The optional [ChatGPT sign-in component](https://github.com/Car1sK/sign-in-chatgpt-leafbook) is distributed separately under an [upstream noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE). Building LeafBook does not install it.
