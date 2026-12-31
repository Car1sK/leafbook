# 版本记录 · Changelog

## 0.7.1 · 2026-12-31

- 复习档生成、补充或修改提纲时，会把考法和对应的原题、续页解答、讲义原文关联起来。只改措辞时保留原有定位。
- 可以按题意找试卷上的题，接着问某个小问、另一种解法或老师在讲义里的讲法。切换试卷时会重新核对同号题。

Exam review links problems, continued solutions and lecture passages while creating or revising the outline. Find a problem by topic, then ask about a subpart or the lecturer’s explanation.

## 0.7.0 · 2026-12-31

- 复习档可以按卷名、年份、页码和题号找原文。讲完一道题，直接问「第二问为什么不等于？」。从旧回答划词开分支或重试时，沿用那一轮的资料。指定的试卷缺题时会提示核对。
- 只要原题时，取材会跳过标明的答案和提示，并隔离历史回答。同一页的多道题可分别定位。
- 支持本机识别扫描 PDF 和 PNG、JPEG 照片。可按页查看进度，中断后一天内重新选择同一文件可接着处理。点引用能回到原页，请核对自动识别的数字和公式。
- 可导入 Word（DOCX）、EPUB、Excel（XLSX）、CSV、TSV。文档保留段落位置，表格标出单元格。大批讲义生成目录时，优先保留点名考点与少见标题。

Exam review now follows paper titles, years, pages, question numbers and subparts. Ask about the next step, branch from an earlier answer or retry that turn. Questions-only requests leave out marked solutions, hints and earlier replies.

Import scanned PDFs, PNG and JPEG images locally. Select the same file again within a day to reuse completed pages. Check numbers and formulas against the original page. DOCX, EPUB, XLSX, CSV and TSV imports include paragraph or cell locations. Outline planning gives more weight to requested topics and distinctive headings.

## 0.6.6 · 2026-12-30

- 复习档按题号分组的作业支持同时讲解。可逐组点选，也可一键生成还没开始的小节。最多同时生成 5 组，其余自动排队。
- 各组可单独停止、重试或取消排队。先完成的内容可直接阅读，保存顺序仍按提纲排列。书架和目录按实际完成的小节更新进度。
- 提问保存后立即进入回答页。划词点「这是什么」等快捷提问时，直接在本机检索选中内容，省去翻译按钮文字的等待。遇到不同语言的资料，仍会在本地查找相关原文。
- 长文优先排版阅读位置附近的内容。本地语义检索按需读取模型，减少内存占用。升级可沿用已有索引。

In Exam review, start several assignment sections together or generate all untouched groups at once. Up to five groups run in parallel. Stop, retry or cancel individual sections. Read any finished section immediately, with the outline order and progress preserved.

New questions open as soon as they are saved. Selection shortcuts such as “What is this?” search the selected words locally, including across languages, without sending the button text for translation. Long chapters render near your reading position. Semantic search loads model data on demand to reduce memory use and reuses existing indexes.

## 0.6.5 · 2026-12-29

- 复习讲题会根据题号、续页标记和解答标题，向前找题干，向后找解答。多考点共用一章时，优先保留各考点的必要依据和同一道题的解题步骤。
- 追问支持 `S3p8`、`S3 第 8 页` 等写法。能确定上一轮引用位置时，可以直接说「上一页」或「下一页」。指定只看某页时，讲解会遵守该范围。

Exam review follows question numbers, continuation headings and answer labels in both directions to reconnect problems with their worked solutions. Each topic gets essential evidence before extra background. In follow-ups, enter `S3p8` or `S3 page 8`, or ask for the previous or next page when the preceding citation is unambiguous. To restrict the search, say “Only use S3 page 8”.

## 0.6.4 · 2026-12-29

- 复习追问可按试卷名优先查找新上传的资料。选中带资料名的句子问「讲这个」时会参考选中的内容。
- 逐题串讲多份作业时，能识别的原题按作业分小节讲解。持续返回内容的资料定位不再被固定的 90 秒时限中断。
- 知识树的节点菜单点开后保持展开。可以放心移动鼠标，点外侧或按 Esc 收起。
- 简略复习减少背景和重复演算，保留关键推导。外语答卷的关键步骤用本书的讲解语言解释。
- 相线等单轴示意图可以直接显示，适用于已保存的图解。

Exam review can look up newly uploaded papers by name, including when you select a reference and ask “Explain this”. Long assignment walkthroughs now use the printed question numbers to plan smaller sections. Active lookups no longer stop at a fixed 90-second deadline. The knowledge tree keeps node actions open as you move the pointer. Click outside or press Esc to dismiss them. Brief exam reviews keep the essential steps in the teaching language, even when the written answer uses another language. Single-axis diagrams such as phase lines now display in existing lessons.

## 0.6.3 · 2026-12-29

- 复习提纲区分整门课考纲、阶段复习资料和局部提示。讲义里的括号批注不再把整本书限定在一道题上。
- 按读者要求安排不同阶段的详略。发现大批讲义或题集遗漏时，自动复查一次，仍有明显缺口会提示具体资料。
- 编排多份作业时，会补充摘要中遗漏的题号和题干，减少跳过中间题目的情况。

Exam review distinguishes course-wide instructions from individual exam guides and local notes. It follows the requested depth for each period. If many course materials are missing, LeafBook checks the outline once more and reports unresolved gaps. LeafBook also recovers question numbers and wording missed in the middle of long assignment summaries.

## 0.6.2 · 2026-12-27

- 深学档从一个具体问题讲起，沿用本书的摸底信息。继续或重生成时会考虑本节目标，跳过或中断的内容不再被当作已讲完。
- 后续各组正文也能打开提纲，查看每节目标、定位中断处或继续学习。目录会显示实际讲完的节数。
- 长题和外语题先展示 AI 整理的读题要点，分清问什么、有哪些已知信息和限制。点任一条即可对照原句。
- 复习档直接展示原题、读题要点和解法。原选项保留供对照，不要求作答或复述。切回深学或速查可继续原有练习。
- 深学和速查的选择题能带着你读原文、辨条件、选做法，再独立作答。可以直接跳到正式选项，也可以先排除干扰项。读题和排除不计分。打开新版离线示例第二章，切到「深学」即可练习。
- 随堂小测和今日复习里的旧题可以按需请 AI 补要点和读题步骤，不改写原题和成绩。

Deep study builds each section around a concrete problem and carries your starting point forward. Open the outline in any group to find unfinished sections and their goals. Skipped or interrupted sections no longer count as covered.

Long and foreign-language questions open with a short summary of the goal, facts and constraints. Select any point to see the original wording. Older quizzes and review cards can request a temporary summary.

Exam review presents the original options, key information and worked solution without asking for an answer. Switch back to Deep study or Quick lookup to resume practice.

Guided multiple-choice questions help you read the original wording, interpret constraints and choose a method. Skip ahead or cross out options at any time. Only the final answer counts. Switch to Deep study in chapter 2 of the new offline sample to try guided practice. Older quizzes can request temporary reading steps.

## 0.6.1 · 2026-12-26

- 书架按需加载阅读器，显示今日复习数量时无需加载题目。生成新书或新章节期间切到别处，回复到达后继续留在你正在读的位置。
- 搜索换词或切换范围后，不会误开上一批结果。中文输入法确认选字时不会跳页。从导图里点搜索结果或复习卡片可以直接回到正文。
- 中断后重新打开书库，可以搜到已保存的正文与追问。新生成的片段会一同保存已核验的出处。复习续写时，即使个别题目核对失败，也能切换查看保留下来的讲解和原稿。
- 检索长中文问题时兼顾末尾关键词。中文考纲命中后，仍会查找所选外语教材。修复部分 PDF 把参考文献之后的章节或习题一起排除的问题。
- 伴学收到提醒后，点击预览会读取最新的已完成消息。预览期间解除关联，继续分析时不会自动关联回去。

The bookshelf loads less up front. Late replies no longer move you away from another book or section. Search waits for the current results, respects text composition and opens the passage from map view.

Saved partial answers and follow-ups are searchable after restart. New checkpoints keep verified citations. Exam review preserves useful work when a later question needs checking. Search covers more of long Chinese queries, foreign-language readings and chapters following a bibliography.

Learn by doing refreshes new messages when you open the preview and respects your choice to unlink a chat.

## 0.6.0 · 2026-12-25

- 伴学新增「发现」和「拓展」。对照你和 AI 的原话找出偏差，复制指令继续工作。也可以只用勾选的记忆找新做法。可从最近的 Codex 会话直接导入，搜索记忆或接着读新消息。切换时保留各条追问草稿，重开回到上次的结果。
- 修复了 Windows 上同时打开同一书库时，因启动文件被短暂占用而无法打开的问题。
- 界面和离线示例支持简体中文与英文。老书库保留原有内容，切换语言不会自动翻译或重新生成。
- 每本书和伴学项目可以单独选择讲解语言。复习时可以设置默认答卷语言，题目有明确要求时逐问处理，引用保留原文。
- 英文学习支持旁支追问、只列原题、核对答案、复述、复习卡片和导出。旧备份可恢复到新版；含语言设置的新版备份请用新版打开。

**Learn by doing** now offers **Discover** and **Explore**. Compare your goal with the AI’s response, copy a better prompt, or start from selected agent notes to find a new use for AI. Pick a recent Codex chat, search notes, and load new messages directly. Switch between results without losing draft questions and reopen the last result.

Windows now retries briefly if a file is busy when two launches open the same library.

The interface and offline sample are available in English and Simplified Chinese. Choose a teaching language for each book or project and a separate default for exam answers. Existing lessons, citations and earlier versions keep their original text. You can import older backups. Use this version or later to restore backups containing language preferences.

## 0.5.0 · 2026-12-22

- 导入 PDF 和 PPTX 后可核对页数、缺失页和文字检索范围。图片页与只有标题的页会单独提示。
- 按题号匹配样卷与解答，补齐连续案例的条件。支持只列原题的练习卷。上传的 PDF 和 PPTX 原件可在本机后台识别图表文字。
- 可以用中文问外语课件，单独指定答卷语言。划词追问会结合所选内容查找。复习讲解会回读原题与依据，按需补查缺项。
- 长资料按全文查找，包含后半部分。侧栏可查看检索与图表识别进度。语义检索准备期间仍可按关键词查找。
- 复习重生成时，个别考法核对失败也能保留其余讲解，可切回上一版。
- 相邻的同一份资料引用合并显示，点开可选具体页，跳过的页不会被补进引用。
- Check imported pages and indexing progress, ask questions across languages, choose the exam answer language, keep useful partial drafts and open individual pages from grouped citations.

升级前请退出 LeafBook 并备份整个 `data` 目录。安装包已包含本机语义检索模型。首次打开旧书库时，索引会在本机更新，已有讲解和历史版本保留。在线生成或追问有时会额外请求当前模型改写检索问句，可能消耗额度。原有的可选 ChatGPT 登录组件 0.3.4 可以继续使用。

Quit LeafBook and back up the entire `data` folder before upgrading. Installers include the local search model. Existing libraries update their indexes on the device and retain saved lessons and earlier versions. Generating a lesson or asking a follow-up can use an additional request to your configured model to translate search terms. The optional ChatGPT sign-in component stays at 0.3.4.

## 0.4.0 · 2026-12-21

- 新增「伴学」。从粘贴的对话、文本文件或本机 Codex 会话中选择需要理解的片段，按项目保存原话、判断依据和追问。
- 讲题优先解释影响解法的关键条件。支持交互式坐标图、无刻度示意图和划词「画图讲」，核对时检查标出的交点。
- 可以在设置中检查 GitHub 正式版，选择官方或第三方镜像下载，按官方摘要验证安装包后手动安装。
- Learn from selected project conversations, explore interactive diagrams, and check for stable releases with verified installer downloads.

从 0.3.5 或更早版本升级，请先退出旧服务，备份书库并手动安装 0.4.0。应用内更新提醒从本版开始提供。可选的 ChatGPT 登录组件仍为 0.3.4。

Users of 0.3.5 and earlier should quit LeafBook, back up their library and install 0.4.0 manually. Release notices start with this version. The optional ChatGPT sign-in component remains at 0.3.4.

## 0.3.5 · 2026-12-21

- 修复修改复习提纲后，中文要点找不到英文题目、反复生成相同「材料缺口」的问题。重新生成时可从本章关联资料找回题目和解答，保留旧版。
- Exam Review can recover original-language questions and solutions after outline edits. Retrying an unmatched chapter keeps the previous answer without adding another identical gap notice.

- 复习档按零基础讲题。先读懂题目、理解原理，再逐问看卷面答案。改进课件中无编号例题和后续答案页的匹配。已生成的讲解保持原样。
- Exam Review now walks beginners through the question and reasoning before giving an exam-ready answer. It pairs unnumbered slide problems with their solution pages and preserves existing lessons.

- 导入 PPTX 后可在「原文与源码」侧栏查看幻灯片、按引用跳转、缩放和下载原件。旧课件可直接补选原件，保留已有引用和笔记。
- View PPTX slides from inline citations, zoom in, and download the local original. Reattach files to older imports from the sidebar without losing citations or notes.

- LeafBook 0.3.5 继续使用独立的 ChatGPT 登录组件 0.3.4。已安装且能正常登录的用户无需重装组件。
- LeafBook 0.3.5 keeps the optional ChatGPT sign-in component at 0.3.4. Existing working installations need no component update.

## 0.3.4 · 2026-12-16

- 正式更名为 **LeafBook**，对齐公开主仓（`Car1sK/leafbook`）与公开登录组件仓（`Car1sK/sign-in-chatgpt-leafbook`），外观主题名称简化为**暖白 / 深色 / 纯白**，重写中英文首页说明并精简界面文案。
- 加固 Mermaid 结构图在独立 SVG 文档打开时的安全边界，补充对应浏览器回归测试。
- Windows 首次安装中断后可再次双击 `start.cmd` 续装；缺少文件、缺少 Node.js 或版本过旧时给出清晰指引。
- 提问在服务接收后才清空；未连模型时可去设置配好后直接返回重试，复述、核对和重出题统一连接提示。
- 模型设置兼容更多完整对话地址并支持点选拉取的模型列表；本机 Ollama 明确区分服务未启动与未下载模型；代理地址支持切换显示或隐藏。
- 更新公开登录组件下载与校验指引（`sign-in-chatgpt-leafbook-0.3.4.sb-login`），选错文件或误存网页时会提示重新下载。
- 更新资料校验、数学排版与测试依赖，改进图解导出与依赖审计。

Renamed to **LeafBook** with public repositories (`Car1sK/leafbook` and `Car1sK/sign-in-chatgpt-leafbook`), simplified appearance names (**Warm Light / Dark / Pure White**), and rewritten bilingual documentation. Hardened Mermaid SVG rendering when opened as a standalone document. Windows setup now recovers cleanly after an interrupted install, unsent questions stay intact when no model is connected, and model settings accept more endpoint formats with selectable model lists and clearer Ollama guidance. Updated the public sign-in component (`sign-in-chatgpt-leafbook-0.3.4.sb-login`) along with validation, math rendering, and test dependencies.

## 0.3.3 · 2026-12-16

- 网址导入改为后台解析，保留更多标题、列表、表格、代码与常见公式结构；单页过大或过复杂时提示改用粘贴。
- 修复部分资料文件名导致标题截断、备份无法恢复的问题；图解保留链接文字，单个公式出错不影响阅读其余内容。
- Linux 设置仅展示可用通道；手填本机 Ollama 地址后可直接切换免密模式；设置提醒停留更久。
- 独立 ChatGPT 登录组件补齐第三方许可声明；账号与书库保留。
- 限制默认测试并发，降低多核环境下浏览器测试同时启动的偶发失败，并加强源码交付检查。

Web imports now run in the background and retain richer document structure. Fixed backup recovery for certain filenames, kept diagrams readable when a formula fails, clarified model setup on Linux, added complete third-party notices for the optional ChatGPT component, and strengthened source verification.

## 0.3.2 · 2026-12-16

- 新书库内置《数据结构期中复习（示例）》与两份 PDF 原件，无需密钥即可查看示例、对照原题和确认存疑题。
- Windows 支持首次双击 `start.cmd` 自动安装与构建；本机 Ollama 支持免密预设，普通接口首次保存校验地址与密钥。
- ChatGPT 登录改为通过[独立组件](https://github.com/Car1sK/sign-in-chatgpt-leafbook)提供，适用上游[非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)。
- 跨书引用改为显式点选概念名且仅当次生效；公开资料匹配默认关闭；切换服务后中断的自动续写与核对不转发给新服务。
- 修复图解与导入内容可能触发的意外联网，过滤模型错误回显，清理导出中的本地路径与临时链接参数；Anki 导出保留代码尖括号与比较符。
- 加强本机访问与文件读取限制，文档解析迁至后台，改进移动节点弹窗、深色主题对比度与公式排版。

New libraries include an offline sample with both source PDFs. ChatGPT sign-in moved to a separately licensed optional component. Added keyless local Ollama setup, one-question cross-book concept sharing, safer imports/exports and public matching defaults, background document parsing, and stricter local security checks.

## 0.3.1 · 2026-12-16

- 增加中英文入门说明、示例、贡献与安全指南及跨平台自动检查。
- 修复迟到的登录回调覆盖当前模型通道的问题。

Added bilingual onboarding, sample materials, contribution/security guides, and cross-platform checks. Prevented late sign-in callbacks from overriding the active provider.

## 0.3.0 · 2026-12-16

- 复习档按考试范围、题型与解题条件组织讲解，支持单书 300 份个人资料与 PDF 原页对照，备考期间暂停长期复习排期。
- 主线遇分叉或每满三节自动分组；支持断流后划词提问、节点内多轮追问与切换回答历史版本。
- 新小测独立求解核对，存疑题暂停判分并支持单题重出或手动确认，保留历史作答记录。

Exam-oriented review, PDF originals, branching discussions, answer history, and independent quiz verification with local SQLite migration.

## 0.2.0 · 2026-12-12

加入独立的补充搜索配置与单章资料补充，更新桌面使用说明。

Added supplemental search settings, chapter-level source discovery, and desktop guidance.
