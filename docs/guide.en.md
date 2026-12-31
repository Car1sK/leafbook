# LeafBook · English guide

[English home](../README.en.md) · [Run from source](#run-from-source) · [中文指南](guide.md)

LeafBook 0.7.1 supports English and Simplified Chinese. [Download an installer](../README.en.md#install-leafbook) or [run from source](#run-from-source).

## Choose your languages

- **Interface language** in Settings changes menus, buttons and messages. Use the globe in the top bar to switch quickly. New installations follow your system. Existing profiles stay in Chinese until you switch.
- **New book language** sets the default for future books. Choose **Explanations** when creating a book or open the language row in its contents panel to change it later. **Learn by doing** keeps a separate language for each project.
- **Sources** can mix languages. LeafBook uses the original text for search and citations. Short questions and mixed pages may be ambiguous. Select the exact phrase or include a document and page number for a more specific search.
- **Exam answers** appears in Exam review. Choose the explanation language, English, Simplified Chinese or a different language by name. This is a fallback for parts without an explicit language requirement. A specific request for this turn takes priority over a mandatory book instruction, then the question or exam instructions apply. A translation task keeps its required target language. Check the original before submitting an answer.

For example, set explanations to Chinese and exam answers to English. You can study an English paper with Chinese guidance and still see the English reasoning required on the exam. If one part requires French, that part uses French. To practice just one answer in another language, ask for it explicitly. Typing a question in a different language alone does not change the book.

Switching the interface does not translate existing lessons or change a running request. An interrupted answer continues in its previous language. Regenerating a completed answer uses the current book settings and keeps the previous version. Changing a preference does not make a model request.

## Open the bookshelf

In a source checkout, follow [Run from source](#run-from-source). For [packaged versions](../README.en.md#install-leafbook), select the right installer. On Linux use amd64 or x86_64 for Intel/AMD and arm64 or aarch64 for ARM. Launch LeafBook from your applications menu. A local service opens the bookshelf in your default browser. Keep the terminal open on Windows and Linux. On macOS, quit from the app menu.

## Follow the sample

You can read the example, open its PDFs and resolve a disputed answer without a model or an API key. The conversations are already saved. **New questions, new lessons and replacement quizzes require a model.**

1. Open **Data Structures Midterm Review**. If it is missing, switch the interface to English and select **Open sample book**. Switching languages alone does not add or remove books.
2. Open **Binary search boundaries**. The exercise compares the first position at which a value is at least 4 with the first position at which it is strictly greater than 4.
3. In **Knowledge tree**, select **Which way do we go on a match?**. One follow-up asks what happens if the target is 9. No value exceeds 9. By the rule on page 1, return the length, 5. That is a sentinel, not an index to read.
4. Select **Back to chapter**. Open the citation `S2 · p.2` to see the [original exercise](../examples/bounds/practice.pdf). The [exam scope](../examples/bounds/scope.pdf) is a separate document, S1.

The demo below shows two new questions about the same exercise. We’ve trimmed the wait for each answer.

![A reader asks why both 4s are skipped, follows up about 9, then returns to the highlighted line with both questions saved.](media/side-question.en.gif)

### Check a disputed answer

The sample opens in **Exam review**. This mode shows the question, key information, original options and worked solution without asking for an answer. Earlier attempts are preserved and spaced review is paused.

The sample deliberately labels option A as correct while its explanation says B. Switch to **Deep study**. When grading pauses, expand **See the conflict and original explanation**.

- The PDF asks for an **index**, starting at zero. Both 4s fail the strict comparison. The first larger number is 9 at index 4.
- Choose **Set correct answer**, select **B** and click **Confirm B**. You can answer the corrected quiz and use the version arrows to inspect the previous one.
- **Replace question** calls your model. You do not need that button for the walkthrough. Automated checks can miss errors, so always verify critical steps.

## Read in steps

Existing sample books keep your work. If chapter 2 has no quiz, download the [updated sample](../examples/bounds/study-book.en.json) and use **Restore backup** on the bookshelf to open it as a separate copy.

Open chapter 2 of the new offline sample. **Key information** summarizes the goal, given facts and limits in the teaching language. It opens automatically for long or foreign-language questions. Select a point to check the exact wording in the question.

For optional practice, switch to **Deep study** and select **Read in steps**. **Quick lookup** generates practice only when requested. Identify what the question asks, decide whether the right endpoint counts in a `half-open interval`, then choose which positions to rule out. Select an underlined phrase to jump to that step. Each step offers a single choice with feedback. You can change your mind, go back or skip to the final question.

Use the control beside a choice to cross it out or restore it. Selecting the choice itself submits your answer. Only final answers count toward your score. Reading checks and exclusions never create review cards. Trying again clears the practice selections.

Built-in guides work offline. In a quiz or a daily review, **Summarize with AI** and **Read in steps with AI** send only the question and its choices to your configured model. This may use model credits. The temporary guide does not change the original quiz and is cleared when you leave. The independent answer check covers the final question. Check the original wording if a summary or a reading step seems wrong.

## Study your own material

In Deep study, open the outline above any group of sections. The contents show how many sections have been completed. You can jump to a partial draft or retry it. If you continue past a gap, the model is asked to supply any essential prerequisite.

Press `Ctrl+K` (`⌘K` on Mac) to search lessons and follow-ups. Use the arrow keys to select a result and press Enter to read it, even from the map. If another tab is generating an answer, select **Refresh progress** to see what has been saved. To stop generation, use the tab where you started it.

### Connect a model

In **Settings**, choose one of these paths.

- **Local Ollama** on Windows, macOS or Linux. Start Ollama and download a model first. Choose **Local Ollama**, then **Fetch models** and select it. No API key is needed. You still need a running model.
- **OpenAI-compatible API** on Windows or macOS. Enter the provider’s base URL, key and model name. You can also paste a full chat completions endpoint. A new endpoint needs its own credentials.

Choose **Test connection**, then **Save and enable**. If a question is waiting for a model, use **Open settings**, finish setup and retry. A connection test or generation request can use paid provider credits.

A brief review trims repetition while keeping the steps needed to understand a solution. If the exam answer uses another language, the reasoning still explains the key steps in your teaching language.

For a course with multiple exams, specify the order and depth you want. For example, ask for a brief review before the first midterm and detailed coverage after it. A note in one exam guide applies to that period. If the plan misses many lectures or exercises, LeafBook asks the same model to revise it once. This may use extra credits. If substantial gaps remain, LeafBook identifies them before saving a new book.

For a question-by-question walkthrough, LeafBook first looks for printed question numbers locally. When the assignments and ranges are clear, it splits a long set into sections of up to three questions. If an earlier request timed out before any text appeared, retry the empty chapter after upgrading.

Once the first section starts, open **Show outline**. Select **Generate** for the sections you want, or **Generate N remaining sections** to start all untouched groups. Up to five groups run in parallel and the rest wait in a queue. Each group uses a separate model request. LeafBook keeps the original question order and preserves completed answers and interrupted drafts.

Use **Go to** to read a section, **Stop** to stop just that section or **Cancel** to remove a queued section. You can switch chapters in the same book. Returning to the shelf or closing the page stops the requests started on that page.

### Find a question

In **Exam review**, creating, extending and revising the outline links each method to its questions, verified continuation pages and relevant lecture passages. Wording edits retain these links. To switch papers, use the new title and question number. Unless you or the chapter restrict the search, LeafBook also checks later uploads.

Try “Explain the convolution problem on Midterm 2”, then “What about part b?” or “How does the last method work?” To switch topics, try “What about the step function problem on this paper?” You only need to specify a year or title when the evidence is ambiguous.

- **Several questions on one page.** Try “In the 2026 Final, explain Question 4” or “Explain S2 page 3 Question 4”. You can use English or Chinese numbering, including `S2 第 3 页第 4 题`.
- **Follow up.** Once LeafBook has located a single question, ask “Why does part b work?” It can return to that question even if the previous answer omitted the citation. An explicit change such as “Explain Question 5” or “Switch to S3 Question 4” takes priority. If the last turn covered several papers or questions, specify both the paper and the number.
- **Practice first.** Ask “Show S2 Question 4 and its subparts only, no answers or explanations.”

If a solution spans several pages, ask “Explain the worked solution on S3p8”. LeafBook prioritizes that page and checks nearby pages in the same document for matching question numbers, continuation headings and answer labels. You can also select “S3 page 8” and ask “How does this page relate to page 7?” When the preceding citation is clear, try “Continue on the next page”. To limit the search, say “Only use S3 page 8”.

### Try one handout

1. On the bookshelf, choose **Exam review**, enter a course title and use **Upload exam materials** to select a PDF. Try the [public practice sheet](../examples/bounds/practice.pdf) first if you want to avoid sharing personal material.
2. In **Scope and requirements**, try `Explain Question 1 on page 2. Give the final exam answer in English.` Choose **Generate outline**. Without a syllabus, LeafBook will infer topics from your material.
3. Open a lesson and click a citation to verify the source. Select a phrase to ask about it. In a side conversation, **Ask** continues the discussion and **New branch** starts a new one. To try an alternative route through the lesson, use the branch button between sections.
4. Check numbers, symbols and chart labels against the original. PowerPoint previews are static, so fonts and shapes can differ and embedded audio and video will not play.

For a longer course, choose **Deep study** and continue section by section. **Quick lookup** covers a single question.

### Import scans and other files

Select local files when creating a book or add them to an existing book. Each book accepts up to 300 personal sources, with up to 2 million extracted characters per file.

| File | Limit per file | How to check the source |
|---|---|---|
| PDF (including scans), PPTX | 30 MiB | Open a citation to see the page or slide. Each PDF can have up to 3,000 pages. |
| PNG, JPEG (.jpg, .jpeg) | 30 MiB | Each photo is saved locally as a one-page PDF. |
| Word (.docx), EPUB, Excel (.xlsx) | 30 MiB | Check headings or line numbers in books and documents, or sheet names and row numbers in Excel. |
| CSV, TSV, UTF-8 text, Markdown, code | 10 MiB | Use line numbers and, for tables, column headers. |

Convert older .doc, .xls and .ppt files to their newer formats first. Word, EPUB and spreadsheet imports keep only text and section or row references. LeafBook does not retain the files or their layout. Excel formulas use saved results without recalculation.

**Scans and photos** are read offline on your CPU. Desktop installers include RapidOCR (PP-OCRv6). [Source builds](#run-from-source) default to Tesseract. PDFs imported by URL use only the existing text layer. Download a scanned PDF first, then import the local file.

If recognition stops, **select the same file again within a day** to reuse pages with recognized text. If no text was found, try a clearer scan. Check question numbers, decimal points, minus signs and other symbols against the page before solving a problem.

Photos must fit within 25 megapixels and 16,000 pixels per side. The converted PDF must also fit within 30 MiB. PPTX, DOCX, EPUB and XLSX files can expand to 50 MiB, with up to 8 MiB per text part. PDFs and plain text imported by URL are limited to 15 MiB.

## Learn by doing

Choose **Learn by doing** on the shelf. Each project keeps its own language and history. It creates no tests or review tasks.

**Discover** compares the result you requested with the AI’s plan. If you want each draft as soon as it is ready and the AI plans to save them all at the end, you can see the conflicting lines and copy a prompt asking for independent delivery. A chat that went well can still yield a useful idea under **Explore**.

**Explore** suggests a new way to use AI, even without a question. For example, turn timestamped interviews into an index that links each edited quote back to a recording. **Try another direction** requests a new idea immediately using just the current excerpt, method and use. It does not reopen your original chat or notes.

1. Choose **Recent chats** to list local Codex chat titles. Pick a chat to read it. You can also paste a chat ID or a conversation into the same box. Use `User:` and `AI:` labels to identify speakers. Pasting several lines or importing a UTF-8 text or Markdown file opens the local preview directly.
2. **Choose notes** opens a searchable local Codex summary. You can also paste notes from another agent. Select and edit up to six notes. None are selected by default. **Explore from memory** works without a chat. **Reuse last selection** lets you explicitly include notes again in the same project.
3. Review the selected text, notes, goal and destination before choosing **Analyze** or **Explore now**. Local masking may miss sensitive details. Online requests can use provider credits. **More options** includes project naming, detail, public sources and an option to explore only. Previous ideas are compared locally unless you choose to share a list.
4. Switch between **Discover** and **Explore**. Use the arrows to move through results or select the counter to jump to one. Follow-ups send only the current result, quotes and question. Unsent questions stay with each result within the current project. Switching projects or refreshing clears drafts and selected notes. This browser remembers the last project and result.
5. For a linked Codex chat choose **Load updates** to preview new messages. **Project settings** lets you change language, switch or unlink chats, or enable **Follow chat**. Following only checks for completed messages while the page is visible. It never sends them automatically.
6. A method reference describes the technique. Its use in the project is a suggestion. **Public sources** and **Find a source** send only confirmed keywords to public sites and enabled search services. Checking an existing suggestion sends the method, use and selected passage to the model and appends the result.

Your device keeps results, quoted lines, sources, follow-ups, duplicate checks and any saved chat links and positions. Results can reflect the background you provided. LeafBook does not save a separate copy of the whole chat or memory file. Deleting a project leaves the original chat intact. A full data folder backup includes these records. Individual book exports and long-term review do not.

## Run from source

Install [Node.js 24](https://nodejs.org/) and npm. Clone the repository or extract the source ZIP to a writable folder. Windows users can double-click `start.cmd` to install dependencies, build and launch. On any supported system, run these commands from the project root:

```sh
npm ci --no-audit --no-fund
npm run build
npm start
```

For subsequent launches use `npm start`. Open [the local bookshelf](http://127.0.0.1:4310) or the address printed in the terminal if the default port is busy.

For scans and photos, the default reader is Tesseract. To use the same RapidOCR (PP-OCRv6) models as the desktop installers, run `npm run prepare:scans` after building. This downloads and verifies the models. Restart LeafBook to use them.

### Local search

The published installers include a multilingual search model. For a source build, run `npm run prepare:semantic` after building, then restart LeafBook. This downloads about 135 MB. The optional `npm run prepare:semantic -- --mirror` uses a third-party mirror. Both paths check the same pinned files. Keyword and heading search still work without the model. Local search does not generate answers.

Upgrading from 0.6.5 reuses existing semantic indexes. There is no need to import your files again. Source builds generate about 29 MiB of additional files locally from the downloaded model to reduce memory use. Selection shortcuts search locally. To answer your question, LeafBook still sends the selected text and relevant passages to your chosen model.

## Optional ChatGPT sign-in

On Windows and macOS, eligible users can install a separate component under the [upstream noncommercial license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE). LeafBook 0.7.1 uses component 0.3.4. Skip installation if sign-in already works.

1. Choose **ChatGPT sign-in**, then **Download component** to open the [component repository](https://github.com/Car1sK/sign-in-chatgpt-leafbook).
2. Open `sign-in-chatgpt-leafbook-0.3.4.sb-login` and select **Download raw file**. Do not save the web page.
3. Choose **Choose file and install**. After verification, choose **Continue with ChatGPT** and authorize in your browser.

From source, use `npm run enable:chatgpt` or `npm run enable:chatgpt -- <path>`, then restart the app. Use `npm run disable:chatgpt` to disable the component without removing books or accounts.

## Data and network access

LeafBook stores the database, index, PDFs and slides locally. Photos are stored as one-page PDFs. Original files are not sent to models. Remote providers may receive text extracted from them, including text recognized in scans, photos and diagrams, relevant passages from long sources, **entire short sources or selected code**, and source summaries during outline generation. Cross-language search may use an extra model request to rephrase a question. Cross-book references attach only the concept names you select for that one question.

Local Ollama keeps inference on your device. **Auto-match public sources** is off by default. If enabled, it uses your book title online. **Find public sources** is a separate action that also uses the chapter title. Remote images load on request. You can turn off periodic GitHub update checks in Settings.

API and search keys are bound to the service URL and protected by Windows DPAPI or macOS Keychain. Linux supports keyless local Ollama. Do not include credentials, private coursework or library backups in [issue reports](https://github.com/Car1sK/leafbook/issues/new/choose).

## Back up or move your library

Quit LeafBook before copying the entire `data` folder. The installer and a source checkout use different libraries by default.

- **Windows** — `%LOCALAPPDATA%\LeafBook\data`
- **macOS** — `~/Library/Application Support/LeafBook/data`
- **Linux** — `~/.local/share/leafbook/data` or `$XDG_DATA_HOME/leafbook/data`
- **Source** — `data` in the project root

When migrating to a fresh installation, copy the full folder **before first launch**. Never overwrite an existing library. To combine libraries, back up both and import individual JSON exports. Single-book JSON exports (up to 256 MiB) contain extracted text and notes but omit PDFs, slides and photos. Review them before sharing. After restoring, reattach the original PDF, PPTX or photo. For scans and photos, select the same file you imported. Reconfigure credentials on a new computer.

[Return to LeafBook](../README.en.md) · [Contribute](../CONTRIBUTING.md#for-contributors) · [Report security issues privately](../SECURITY.md#private-reporting)
