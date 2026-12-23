#!/bin/bash
set -euo pipefail
umask 022

if [[ $(uname -s) != Darwin ]]; then
  echo "请在 macOS 上构建 LeafBook 安装包。" >&2
  exit 1
fi

version=$(node -p 'require("./package.json").version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "正式版需要三段数字版本号。" >&2; exit 1; }
bundle_id=io.github.car1sk.leafbook
package="LeafBook-$version-macOS-universal.pkg"
work=$(mktemp -d "$PWD/dist/leafbook-macos.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
root="$work/root"
app="$root/LeafBook.app"
contents="$app/Contents"
resources="$contents/Resources"
runtime="$resources/payload/runtime/node"

mkdir -p "$contents/MacOS" "$resources"
ditto dist/payload "$resources/payload"
cp dist/art/LeafBook.icns "$resources/LeafBook.icns"
chmod 755 "$runtime"
lipo "$runtime" -verify_arch x86_64 arm64

# The launcher and installer must support the minimum OS required by both Node slices.
minimum=$(otool -arch all -l "$runtime" | awk '$1 == "minos" {print $2}' |
  sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
[[ -n $minimum ]] || { echo "无法读取内置 Node 的最低系统版本。" >&2; exit 1; }
clang -fobjc-arc -Os -Wall -arch x86_64 -arch arm64 -mmacosx-version-min="$minimum" \
  -framework Cocoa installers/macos/LeafBook.m -o "$contents/MacOS/LeafBook"

cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$bundle_id</string>
  <key>CFBundleName</key><string>LeafBook</string>
  <key>CFBundleExecutable</key><string>LeafBook</string>
  <key>CFBundleIconFile</key><string>LeafBook.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array><string>en</string><string>zh-Hans</string></array>
  <key>LSMinimumSystemVersion</key><string>$minimum</string>
</dict>
</plist>
PLIST
plutil -lint "$contents/Info.plist"

# Preserve valid embedded signatures. Local ad-hoc signing provides no publisher identity.
if ! codesign --verify --strict --all-architectures "$runtime"; then
  codesign --force --sign - --timestamp=none "$runtime"
fi
codesign --force --sign - --timestamp=none "$app"

# Replace the bundle in /Applications on upgrade, never a relocated copy.
pkgbuild --analyze --root "$root" "$work/components.plist"
/usr/libexec/PlistBuddy -c 'Set :0:BundleIsRelocatable false' \
  -c 'Set :0:BundleOverwriteAction upgrade' "$work/components.plist"
pkgbuild --root "$root" --component-plist "$work/components.plist" \
  --identifier "$bundle_id.pkg" --version "$version" --install-location /Applications \
  "$work/LeafBook.pkg"

cat > "$work/requirements.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>arch</key><array><string>x86_64</string><string>arm64</string></array>
  <key>os</key><array><string>$minimum</string></array>
</dict>
</plist>
PLIST
productbuild --product "$work/requirements.plist" --package "$work/LeafBook.pkg" "$work/$package"

# Verify the final product without installing it or launching the user's library.
pkgutil --expand-full "$work/$package" "$work/expanded"
architectures=$(xmllint --xpath 'string(/installer-gui-script/options/@hostArchitectures)' "$work/expanded/Distribution")
if [[ $architectures != *arm64* || $architectures != *x86_64* ]]; then
  echo "安装器必须同时支持 Apple 芯片和 Intel 处理器。" >&2
  exit 1
fi
components=("$work/expanded/"*.pkg)
[[ ${#components[@]} == 1 ]]
component=${components[0]}
extracted="$component/Payload/LeafBook.app"
payload="$extracted/Contents/Resources/payload"
xmllint --xpath "/pkg-info[@identifier='$bundle_id.pkg' and @version='$version' and @install-location='/Applications']" \
  "$component/PackageInfo" >/dev/null
diff -qr "$app" "$extracted"
for binary in "$extracted/Contents/MacOS/LeafBook" "$payload/runtime/node"; do
  test -x "$binary"
  lipo "$binary" -verify_arch x86_64 arm64
done
codesign --verify --strict --all-architectures "$extracted"
codesign --verify --strict --all-architectures "$payload/runtime/node"
node installers/smoke.mjs "$payload"

mkdir -p dist/out
mv "$work/$package" "dist/out/$package"
echo "已验证并生成 dist/out/$package"
