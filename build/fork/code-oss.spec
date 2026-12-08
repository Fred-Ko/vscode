Name: code-oss
Version: %{app_version}
Release: %{app_release}
Summary: 사용자 기능을 추가한 Code - OSS 편집기
License: MIT
URL: https://github.com/Fred-Ko/vscode
Vendor: Fred-Ko
Packager: Fred-Ko
BuildArch: x86_64
Requires: gtk3, nss, libxkbfile, libsecret, libcurl, ca-certificates, libX11-xcb, vulkan-loader, xdg-utils
AutoReqProv: yes

# 앱에 포함된 라이브러리는 시스템 패키지로 노출하거나 요구하지 않습니다.
%global __provides_exclude_from ^/usr/share/code-oss/.*$
# 네이티브 로그인 브로커는 선택 기능이며 업스트림 RPM도 의존성 검사 대상에서 제외합니다.
# Ubuntu용 MSAL 내부 라이브러리를 Fedora 시스템 패키지로 요구하지 않습니다.
%global __requires_exclude_from ^/usr/share/code-oss/resources/app/extensions/microsoft-authentication/dist/(libmsalruntime\.so|msal-node-runtime\.node)$
# Codex 음성 런타임의 libintl.so.8도 앱에 포함되므로 시스템 패키지를 요구하지 않습니다.
%global __requires_exclude ^lib(EGL|GLESv2|vulkan|vk_swiftshader|ffmpeg|intl)\.so.*$
%global _build_id_links none
%global __brp_strip %{nil}
%global __brp_strip_comment_note %{nil}
%global _missing_build_ids_terminate_build 0

%description
VS Code를 기반으로 터미널 개별 확대·복원과 분할 크기 균등화를 추가한 편집기입니다.

%install
mkdir -p %{buildroot}/usr/share/code-oss %{buildroot}/usr/bin
cp -a %{app_source}/. %{buildroot}/usr/share/code-oss/
chmod 4755 %{buildroot}/usr/share/code-oss/chrome-sandbox
ln -s /usr/share/code-oss/bin/code-oss %{buildroot}/usr/bin/code-oss
install -Dm644 %{source_root}/resources/linux/code.png %{buildroot}/usr/share/pixmaps/code-oss.png
mkdir -p %{buildroot}/usr/share/applications
cat > %{buildroot}/usr/share/applications/code-oss.desktop <<'DESKTOP'
[Desktop Entry]
Name=Code - OSS
Comment=사용자 기능을 추가한 코드 편집기
Exec=/usr/share/code-oss/code-oss %%F
Icon=code-oss
Type=Application
Terminal=false
Categories=Development;IDE;TextEditor;
StartupWMClass=Code - OSS
MimeType=text/plain;inode/directory;application/x-code-oss-workspace;
DESKTOP

%post
update-desktop-database /usr/share/applications >/dev/null 2>&1 || :

%postun
update-desktop-database /usr/share/applications >/dev/null 2>&1 || :

%files
%defattr(-,root,root)
/usr/bin/code-oss
/usr/share/code-oss
/usr/share/pixmaps/code-oss.png
/usr/share/applications/code-oss.desktop
