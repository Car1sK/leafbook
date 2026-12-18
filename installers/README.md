# LeafBook installers

The **LeafBook installers** GitHub Actions workflow is started manually. By default the jobs have read-only access. They build the selected commit and store tested packages and their SHA-256 digests as short-lived workflow artifacts. On the main branch the repository owner may specify the numeric ID of an existing empty release draft. Only the attachment job then has write access. It checks the filenames, version and digests before attaching the installers. It cannot publish a release through the provided steps and never changes tags.

Run from a clean checkout with Node.js 24. Install the locked dependencies with `npm ci`, run `npm run build`, and then `node installers/stage.mjs`. This requires an empty `dist/payload` location. The source check rejects private developer files and installed login components. Only the server's runtime dependencies, compiled code, web assets, license files and sample materials are staged.

| Host | Packaging command | Tools |
|---|---|---|
| Windows x64 | `pwsh -File installers/windows/build.ps1` | Inno Setup 6.3 or newer |
| macOS | `bash installers/macos/build.sh` | Xcode Command Line Tools and the macOS SDK |
| Ubuntu x64 or ARM64 | `bash installers/linux/build.sh` | dpkg, rpm, cpio, desktop-file-utils |

The Windows job performs a silent installation and uninstall in a temporary location. Use a clean test machine. On macOS the universal installer is checked on both Intel and Apple silicon. On Linux both DEB and RPM are unpacked and tested. The smoke test runs the bundled Node.js executable with a temporary home and library, tests SQLite full-text search, reads both example PDFs and restarts the service.

Each host runs `node installers/checksums.mjs`. Before publishing, verify the uploaded digests, the Apple silicon check and the regular test workflow. The Windows and macOS packages do not carry trusted publisher signatures. Local ad-hoc signing on macOS does not provide notarization.

When upgrading the runtime, update the archive names and checksums in [node-sha256.json](node-sha256.json) using the [official Node.js distribution](https://nodejs.org/dist/). The optional ChatGPT component stays separate. For a new icon, use `node installers/generate-icons.mjs` with the same Chromium installation as the UI tests.
