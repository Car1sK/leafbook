# The bundled runtime is already built. Preserve its bytes and install no build-id links.
%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none

# Keep native library requirements for Node, but skip tooling in vendored packages.
%global __requires_exclude_from ^/opt/leafbook/(app|node_modules)/.*$

Name: leafbook
Version: %{leafbook_version}
Release: 1
Summary: Local-first study books with branching conversations and PDF citations
License: MIT
URL: https://github.com/Car1sK/leafbook
Requires: xdg-utils
AutoProv: no

%description
LeafBook organizes study materials, branching conversations and review questions
in a local library.

%install
mkdir -p "%{buildroot}"
cp -a "%{_topdir}/stage/." "%{buildroot}/"

%files
%defattr(-,root,root,-)
/opt/leafbook
/usr/bin/leafbook
/usr/share/applications/leafbook.desktop
/usr/share/icons/hicolor/512x512/apps/leafbook.png
