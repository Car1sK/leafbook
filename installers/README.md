# LeafBook installers

The **LeafBook installers** GitHub Actions workflow is started manually. It has read-only repository access. It builds the selected commit and stores tested packages and their SHA-256 digests as short-lived workflow artifacts. It never creates a tag or publishes a release.

Run from a clean checkout with Node.js 24. Install the locked dependencies with `npm ci`, run `npm run build`, and then `node installers/stage.mjs`. This requires an empty `dist/payload` location. The source check rejects private developer files and installed login components. Only the server's runtime dependencies, compiled code, web assets, license files and sample materials are staged.

| Host | Packaging command | Tools |
|---|---|---|
| Windows x64 | `pwsh -File installers/windows/build.ps1` | Inno Setup 6.3 or newer |
| macOS | `bash installers/macos/build.sh` | Xcode Command Line Tools and the macOS SDK |
| Ubuntu x64 or ARM64 | `bash installers/linux/build.sh` | dpkg, rpm, cpio, desktop-file-utils |

The Windows job performs a silent installation and uninstall in a temporary location. Use a clean test machine. On macOS the universal installer is checked on both Intel and Apple silicon. On Linux both DEB and RPM are unpacked and tested. The smoke test runs the bundled Node.js executable with a temporary home and library, tests SQLite full-text search, reads both example PDFs and restarts the service.

Before publishing, run `node installers/checksums.mjs` on each build host, compare the downloaded artifacts with their digests and confirm that the version matches the release. The Windows and macOS packages do not carry trusted publisher signatures. Local ad-hoc signing on macOS does not provide notarization.

When upgrading the runtime, update the archive names and checksums in [node-sha256.json](node-sha256.json) using the [official Node.js distribution](https://nodejs.org/dist/). The optional ChatGPT component stays separate. For a new icon, use `node installers/generate-icons.mjs` with the same Chromium installation as the UI tests.
