#!/usr/bin/env bash
set -euo pipefail
umask 022

deb_arch=$(dpkg --print-architecture)
case "$deb_arch" in
  amd64) rpm_arch=x86_64 ;;
  arm64) rpm_arch=aarch64 ;;
  *) echo "Unsupported architecture: $deb_arch" >&2; exit 1 ;;
esac

version=$(node -p "require('./package.json').version")
base="LeafBook-$version-Linux"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME="$work"
stage="$work/stage"
deb="$work/$base-$deb_arch.deb"
rpm="$work/RPMS/$rpm_arch/leafbook-$version-1.$rpm_arch.rpm"

for file in runtime/node runtime/LICENSE launcher.mjs LICENSE THIRD_PARTY_NOTICES.md; do
  if [[ ! -s "dist/payload/$file" ]]; then
    echo "Missing or empty dist/payload/$file" >&2
    exit 1
  fi
done
mkdir -p "$stage/opt/leafbook"
cp -a dist/payload/. "$stage/opt/leafbook/"
chmod -R u=rwX,go=rX "$stage/opt/leafbook"
chmod 0755 "$stage/opt/leafbook/runtime/node"
install -Dm755 installers/linux/leafbook "$stage/usr/bin/leafbook"
install -Dm644 installers/linux/leafbook.desktop "$stage/usr/share/applications/leafbook.desktop"
install -Dm644 dist/art/leafbook.png "$stage/usr/share/icons/hicolor/512x512/apps/leafbook.png"
desktop-file-validate "$stage/usr/share/applications/leafbook.desktop"

# Build the RPM before adding Debian's control directory to the shared tree.
rpmbuild -bb --target "$rpm_arch" --define "_topdir $work" \
  --define "_tmppath $work" --define "_buildhost localhost" \
  --define "leafbook_version $version" installers/linux/leafbook.spec

deb_depends='xdg-utils, libc6 (>= 2.28), libstdc++6, libgcc-s1'
mkdir "$stage/DEBIAN"
cat > "$stage/DEBIAN/control" <<EOF
Package: leafbook
Version: $version
Architecture: $deb_arch
Section: education
Priority: optional
Maintainer: LeafBook contributors <Car1sK@users.noreply.github.com>
Homepage: https://github.com/Car1sK/leafbook
Depends: $deb_depends
Description: study books with branching conversations and PDF citations
 LeafBook organizes study materials, branching conversations and review questions
 in a local library.
EOF
dpkg-deb --root-owner-group --build "$stage" "$deb"

verify_tree() {
  local root=$1
  diff -qr --no-dereference dist/payload "$root/opt/leafbook"
  diff -qr --no-dereference "$stage/usr" "$root/usr"
  test "$(stat -c %a "$root/usr/bin/leafbook")" = 755
  test "$(stat -c %a "$root/opt/leafbook/runtime/node")" = 755
  node installers/smoke.mjs "$root/opt/leafbook"
}

dpkg-deb --show --showformat='${Package} ${Version} ${Architecture} ${Depends}\n' "$deb" |
  grep -Fx "leafbook $version $deb_arch $deb_depends"
dpkg-deb --extract "$deb" "$work/deb"
verify_tree "$work/deb"

rpm -qp --queryformat '%{NAME} %{VERSION}-%{RELEASE} %{ARCH}\n' "$rpm" |
  grep -Fx "leafbook $version-1 $rpm_arch"
rpm -qp --requires "$rpm" | grep -Fx xdg-utils
mkdir "$work/rpm"
rpm2cpio "$rpm" | (cd "$work/rpm" && cpio -idm --quiet --no-absolute-filenames)
verify_tree "$work/rpm"

mkdir -p dist/out
mv "$deb" dist/out/
mv "$rpm" "dist/out/$base-$rpm_arch.rpm"
