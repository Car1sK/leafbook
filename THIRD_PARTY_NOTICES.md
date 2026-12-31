# 第三方声明 · Third-party notices

[MIT](LICENSE) 适用于 LeafBook 自主代码、说明和自制示例。下列依赖、字体及可选登录组件各自的版权和许可保持不变。模型服务、搜索服务及读者导入的资料另受相应条款约束。

The root MIT license covers original LeafBook code, documentation and examples. Each dependency, font and separately distributed component retains its own terms. Check the installed package and its notices before redistributing a build. This project does not grant rights to third-party services or materials uploaded by readers.

## 扫描识别 · Local scan recognition

安装包使用 [RapidOCR 3.10.1](https://pypi.org/project/rapidocr/3.10.1/) 随附的两份 PaddleOCR PP-OCRv6 small 模型。模型在本机运行。字表从识别模型的元数据提取。

The unmodified ONNX detection and recognition models distributed by RapidOCR are derived from [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR). Both are licensed under Apache 2.0. The character list is extracted from the recognition model metadata. See `server/dist/models/rapidocr/LICENSE` and `MODEL_LICENSES.md` in the distribution for the license and model credits.

## 本地语义检索 · Local semantic retrieval

安装包包含 [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) 的[量化 ONNX 文件和分词器](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78)。源码用户单独下载这些文件。LeafBook 从这些文件生成紧凑词表，并将词向量查表移到模型计算图外，按需读取原始权重。模型仅在本机运行。

The multilingual E5 model by Liang Wang and collaborators uses the [Microsoft MIT license](https://github.com/microsoft/unilm/blob/master/LICENSE). The ONNX conversion is provided by Xenova. LeafBook derives a compact vocabulary and a modified ONNX graph that takes word embeddings read on demand from the original weights. [ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE) is also distributed under the MIT license.

```text
MIT License

Copyright (c) Microsoft Corporation. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 本机语言识别 · Local language identification

LeafBook 使用 [franc-min 6.2.0](https://github.com/wooorm/franc/tree/6.2.0/packages/franc-min) 在本机判断资料语言。其[上游许可](https://github.com/wooorm/franc/blob/6.2.0/license)如下。间接依赖 trigram-utils、n-gram 和 collapse-white-space 的许可随各包保留。

LeafBook uses franc-min for on-device language detection. The notice below covers franc-min. Its dependencies ship with their own license files.

```text
(The MIT License)

Copyright (c) 2014 Titus Wormer <tituswormer@gmail.com>
Copyright (c) 2008 Kent S Johnson
Copyright (c) 2006 Jacob R Rideout <kde@jacobrideout.net>
Copyright (c) 2004 Maciej Ceglowski

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## 本机图表识别 · Local figure recognition

图表识别使用 [Tesseract.js](https://github.com/naptha/tesseract.js) 与[中英文语言数据](https://github.com/naptha/tessdata)。随程序保留 Tesseract 的 Apache 2.0 许可、[PDFium 的声明](https://github.com/hyzyla/pdfium/blob/main/THIRD_PARTY_NOTICES.md)和对应依赖的许可文件。

Language data is distributed with the server under `server/dist/ocr`. Keep the language package notices and the Apache 2.0 license alongside these files. The PDFium wrapper includes its license and notices in `node_modules/@hyzyla/pdfium`.

## 安装包 · Installers

安装包随附 Node.js，其许可与内嵌依赖声明见安装目录中的 `runtime/LICENSE`。服务端依赖保留各自的许可文件。应用图标使用 Lucide 的 BookMarked，许可随网页的第三方声明提供。

The installers include Node.js with its bundled notices in `runtime/LICENSE`. Server packages retain their own license files. The LeafBook icon uses Lucide's BookMarked glyph. The Lucide notice is included in `app/web/dist/THIRD-PARTY-NOTICES.txt`.

## 核心依赖 · Core dependencies

锁定版本、完整性校验和依赖关系见 [package-lock.json](package-lock.json)。源码安装时由 npm 获取这些包。Exact versions and integrity hashes are in the lockfile. See the [server](server/package.json) and [web](web/package.json) manifests for direct dependencies.

| Packages | Purpose | License |
|---|---|---|
| React, React DOM, @xyflow/react | Reading interface and chapter tree | MIT |
| react-markdown, mdast-util-from-markdown, remark-gfm, remark-math, rehype-katex, KaTeX | Markdown, math and interactive exercises | MIT |
| Mermaid, Shiki | Diagrams and syntax highlighting | MIT |
| elkjs 0.12.2 | Diagram layout | EPL-2.0 OR GPL-3.0-or-later. The build uses EPL-2.0. |
| DOMPurify 3.5.1 | Content sanitization | MPL-2.0 OR Apache-2.0. The build uses Apache-2.0. |
| lucide-react | Interface icons | ISC, including the upstream Feather MIT notice |
| Express, Undici, Zod, parse5, ts-fsrs | Local server, model requests, validation, HTML extraction and scheduling | MIT |
| @hyzyla/pdfium | Render local PDF pages for figure recognition | MIT, includes PDFium and its third-party notices |
| fast-png | Encode visible page regions | MIT |
| tesseract.js, tesseract.js-core | Offline image text recognition | Apache-2.0 |
| @tesseract.js-data/eng, @tesseract.js-data/chi_sim | Language data packages | MIT package, Apache-2.0 trained data |
| onnxruntime-web, onnxruntime-common | Local CPU inference | MIT |
| @huggingface/tokenizers | Local tokenizer | Apache-2.0 |
| unpdf 2.2.3 | Server-side PDF extraction | MIT, includes Apache-2.0 PDF.js and separately licensed decoders |
| pdfjs-dist | PDF page rendering | Apache-2.0, with separate resource notices |
| @meshesha/pptxjs, fflate | Local PowerPoint slide previews and decompression | MIT |
| TypeScript, playwright-core | Development and testing | Apache-2.0 |
| Vite, @vitejs/plugin-react, esbuild, Vitest, fast-check, type declarations | Development and testing | MIT |

服务端的 unpdf 包含 PDF.js 及 JBIG2、OpenJPEG 解码器。分发服务端依赖时，保留 `node_modules/unpdf/dist/licenses/` 下的许可文件。

The server installation includes the PDF.js, JBIG2 and OpenJPEG notices in `node_modules/unpdf/dist/licenses/`. Keep this directory with unpdf when redistributing the server dependencies.

The web build copies the [PDF.js license](https://github.com/mozilla/pdf.js/blob/master/LICENSE) and the applicable character map, font, color profile and WebAssembly notices alongside their files in `web/dist/pdf-assets/`. Keep these files together. See also [KaTeX licensing](https://github.com/KaTeX/KaTeX/blob/main/LICENSE) and [Lucide licensing](https://lucide.dev/license).

## 构建时的许可与源码 · Built assets

构建生成的 `web/dist/THIRD-PARTY-NOTICES.txt` 随页面提供。它列出网页运行依赖及其间接依赖的锁定版本、获取地址和许可正文。实际页面可能只用到其中一部分。再次提供构建产物时，请同时保留声明与 PDF 资源目录。数学排版包的[上游 MIT 许可](web/licenses/remark-math.txt)对应锁定的 remark-math 和 rehype-katex 版本。

The build includes `THIRD-PARTY-NOTICES.txt` alongside the web application. Keep it and the PDF resource notices with the build.

- The source code for [elkjs 0.12.2](https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d) is available under [EPL-2.0](https://www.eclipse.org/org/documents/epl-2.0/EPL-2.0.txt). The build includes the license and identifies this source location.
- [DOMPurify 3.5.1](https://github.com/cure53/DOMPurify/tree/64db587148c15e3c7be227f360e0c6d2f139e536) is provided under the Apache-2.0 option. Its bundled notices are retained.
- PDF.js includes separate licenses for Foxit and Liberation fonts, CMaps, ICC profiles and the OpenJPEG, JBIG2 and QCMS decoders. The corresponding files are in `pdf-assets/standard_fonts/`, `pdf-assets/cmaps/`, `pdf-assets/iccs/` and `pdf-assets/wasm/`.

## 独立安装的账号组件 · Optional account component

LeafBook 主程序不附带登录组件、OpenAI 品牌图标或账号凭据。你可以在设置中单独安装[与本版匹配的组件](https://github.com/Car1sK/sign-in-chatgpt-leafbook/tree/210ca8c526051e6199b743a1aa715e73f8ee340a)。组件仅限[非商业许可](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)允许的用途，下载文件保留原许可、修改声明和依赖许可。LeafBook 的 MIT 许可不扩展到该组件。请勿将本机的组件目录一并分发。

ChatGPT sign-in is a [separate download](https://github.com/Car1sK/sign-in-chatgpt-leafbook/tree/210ca8c526051e6199b743a1aa715e73f8ee340a). The OpenAI Sign-in with ChatGPT Devkit Noncommercial License applies to that component, including its modifications. Its own source, notices and runtime dependency inventory are maintained separately. The MIT grant covers LeafBook's original implementation. The names OpenAI and ChatGPT identify the compatible service. No endorsement or trademark license is implied.
