# 参与贡献 · Contributing

欢迎用中文或英文反馈问题或提交改动。涉及安全或隐私问题时，请先阅读[安全反馈](SECURITY.md)。

## 复现与开发

- 反馈问题时请写清版本、操作系统、学习模式、最短复现步骤与预期结果。请用[二分查找示例](examples/bounds/study-book.json)或自制虚构材料复现，不要上传真实课程原件或个人书库。
- 请从新分支开发。使用 Node.js 24 和 npm，在仓库根目录运行 `npm ci` 和 `npm run build`。开发时开两个终端分别运行 `npm run dev:server`（默认 4310 端口）和 `npm run dev:web`（默认 5173 端口）。端口冲突时，在两个终端将 `STUDY_BOOK_PORT` 和 `STUDY_BOOK_WEB_PORT` 设为同一组空闲端口。
- 默认数据目录位于项目根目录，而默认模型配置与凭据由同一系统用户共享。手工实测请同时把 `STUDY_BOOK_DATA_DIR` 和 `STUDY_BOOK_SECRET_DIR` 指向新的空目录，仅换项目目录无法隔离凭据。macOS 测试请使用仓库自带的模拟钥匙串。
- 修复 bug 优先补充可复现的回归测试，一次改动聚焦一个行为，并同步核对阅读正文、导出和恢复等相关入口。界面改动请用虚构数据检查**暖白、深色、纯白**三套外观主题。
- 严禁提交密钥、代理凭据、个人设置、授权回调链接、书库数据或构建产物。

## 提交前检查 · Checks

```sh
npm ci
npm run build
node node_modules/playwright-core/cli.js install chromium
npm run typecheck
npm test
npm run audit:runtime
npm run audit:all
node scripts/check-source.mjs
```

两项依赖审计需要联网，分别检查运行依赖与全部依赖，存在高危或严重公告时会失败；升级锁文件后请重新跑测试。公式渲染与 Markdown 数学插件共用根目录同一份 KaTeX 版本，升级时请一并检查正文、题卡和图解。

在 Git 仓库中，`check-source.mjs` 会校验已跟踪索引与工作区；在直接下载的 ZIP 解压目录中则会校验目录本身（自动跳过依赖、构建输出和编译缓存），无需 Git。请在干净目录运行自检，不要影响已有 `data` 书库。

浏览器测试使用无头 Chromium，可用 `STUDY_BOOK_BROWSER_EXECUTABLE` 指定已有可执行文件；本机无浏览器时会跳过，设置 `STUDY_BOOK_BROWSER_TESTS=1` 可强制执行。Windows DPAPI、macOS 钥匙串和可选登录组件测试仅在对应环境执行；自动化测试使用模拟模型和临时目录，不需要真实密钥。

## 可选登录组件 · Optional sign-in

请先在未安装登录组件的干净副本中验证 LeafBook 主程序。如需测试可选的 ChatGPT 登录功能，请先确认使用场景符合上游[非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)，再运行 `npm run enable:chatgpt`、`node scripts/check-source.mjs --with-chatgpt` 和 `npm test`。设置 `STUDY_BOOK_COMPONENT_FILE` 为下载文件的绝对路径，可额外验证本地安装与损坏文件拦截。停用请运行 `npm run disable:chatgpt` 并重启。切勿提交 `.sb-login` 文件、下载缓存或授权记录。[组件的源码、许可与测试](https://github.com/Car1sK/sign-in-chatgpt-leafbook)在独立公开仓库维护。

## For contributors

Issues and pull requests in English or Chinese are welcome. Read the [security policy](SECURITY.md) before reporting anything sensitive. Include the version, OS, study mode, minimal reproduction steps, and expected result, using the [bundled sample](examples/bounds/study-book.json) or synthetic files rather than personal material.

Work on a focused branch with Node.js 24 and run the checks listed above. For development, build once and run `npm run dev:server` and `npm run dev:web` in separate terminals. If default ports are occupied, set `STUDY_BOOK_PORT` and `STUDY_BOOK_WEB_PORT` to the same free pair in both terminals. Set both `STUDY_BOOK_DATA_DIR` and `STUDY_BOOK_SECRET_DIR` to fresh directories for manual tests, since separate checkouts share OS-level provider settings. Use the mock Keychain in tests on macOS.

Add a regression test for reproducible bugs and check related flows such as export and restore. For UI changes, verify **Warm Light**, **Dark**, and **Pure White** appearances with synthetic content. Include a short summary and your actual test results in the PR. Never commit secrets, personal libraries, local settings, or build artifacts.

The two online audits check runtime and full dependency trees and fail on high or critical advisories. `scripts/check-source.mjs` inspects the Git index inside a clone or the extracted folder in a ZIP archive without Git; always run it from a clean copy.

For eligible noncommercial use of the optional ChatGPT component, see the [upstream license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE), the [public component repository](https://github.com/Car1sK/sign-in-chatgpt-leafbook), and the [installation guide](README.en.md#optional-chatgpt-sign-in). After installing, run `node scripts/check-source.mjs --with-chatgpt` and `npm test`. Setting `STUDY_BOOK_COMPONENT_FILE` exercises local installation and rejection of corrupt files. Never commit that file.

Set `STUDY_BOOK_BROWSER_TESTS=1` to require the Chromium suite, or point `STUDY_BOOK_BROWSER_EXECUTABLE` to an existing browser binary. OS-specific credential tests run only on matching platforms; automated tests use mocked models and temporary storage.
