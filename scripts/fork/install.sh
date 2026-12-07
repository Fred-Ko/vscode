#!/bin/sh
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root.
set -eu

fail() { printf '오류: %s\n' "$*" >&2; exit 1; }
fetch() { curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --proto '=https' --proto-redir '=https' "$@"; }

main() {
	version=latest
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--version) [ "$#" -ge 2 ] || fail '--version 뒤에 릴리즈 태그를 지정하세요.'; version=$2; shift 2 ;;
			-h|--help)
				printf '%s\n' '사용법: sh install.sh [--version 릴리즈태그]' '지원: macOS ARM64, Fedora x86_64(dnf)' 'macOS 기본 설치: ~/Applications, 명령: ~/.local/bin/code-oss' '설치 경로 변경: CODE_OSS_INSTALL_DIR, CODE_OSS_BIN_DIR'
				return ;;
			*) fail "알 수 없는 옵션: $1" ;;
		esac
	done
	case "$version" in ''|*[!A-Za-z0-9._-]*) fail '올바른 릴리즈 태그를 지정하세요.' ;; esac
	command -v curl >/dev/null 2>&1 || fail 'curl이 필요합니다.'
	case "$(uname -s):$(uname -m)" in
		Darwin:arm64) platform=macos; asset=code-oss-macos-arm64.zip ;;
		Linux:x86_64)
			platform=fedora; asset=code-oss-linux-x86_64.rpm
			command -v dnf >/dev/null 2>&1 || fail 'Linux에서는 Fedora의 dnf가 필요합니다.' ;;
		*) fail 'macOS ARM64와 Fedora x86_64만 지원합니다.' ;;
	esac
	if command -v sha256sum >/dev/null 2>&1; then hash_command=sha256sum
	elif command -v shasum >/dev/null 2>&1; then hash_command=shasum
	else fail 'SHA-256 확인을 위해 sha256sum 또는 shasum이 필요합니다.'; fi

	repository=https://github.com/Fred-Ko/vscode
	if [ "$version" = latest ]; then
		resolved=$(fetch --output /dev/null --write-out '%{url_effective}' "$repository/releases/latest")
		case "$resolved" in "$repository/releases/tag/"*) version=${resolved##*/} ;; *) fail '최신 릴리즈를 찾지 못했습니다.' ;; esac
		case "$version" in ''|*[!A-Za-z0-9._-]*) fail '최신 릴리즈 태그가 올바르지 않습니다.' ;; esac
	fi
	base_url="$repository/releases/download/$version"
	temporary=$(mktemp -d "${TMPDIR:-/tmp}/code-oss-install.XXXXXX")
	stage=
	target=
	trap 'if [ -n "$stage" ]; then if [ -d "$stage/previous.app" ] && [ ! -e "$target" ]; then mv "$stage/previous.app" "$target"; fi; rm -rf "$stage"; fi; rm -rf "$temporary"' EXIT
	trap 'exit 1' HUP INT TERM
	printf 'Code - OSS %s 다운로드 중…\n' "$version"
	fetch "$base_url/$asset" --output "$temporary/$asset"
	fetch "$base_url/SHA256SUMS" --output "$temporary/SHA256SUMS"
	expected=$(awk -v name="$asset" '$2 == name { print $1 }' "$temporary/SHA256SUMS")
	[ "${#expected}" -eq 64 ] || fail '릴리즈 체크섬이 없거나 중복되었습니다.'
	case "$expected" in *[!a-fA-F0-9]*) fail '릴리즈 체크섬 형식이 올바르지 않습니다.' ;; esac
	if [ "$hash_command" = shasum ]; then actual=$(shasum -a 256 "$temporary/$asset" | awk '{ print $1 }')
	else actual=$(sha256sum "$temporary/$asset" | awk '{ print $1 }'); fi
	[ "$actual" = "$expected" ] || fail '다운로드 파일의 SHA-256이 일치하지 않아 설치하지 않았습니다.'

	if [ "$platform" = fedora ]; then
		if [ "$(id -u)" -eq 0 ]; then dnf --assumeyes install "$temporary/$asset"
		else command -v sudo >/dev/null 2>&1 || fail 'RPM 설치에 sudo가 필요합니다.'; sudo dnf --assumeyes install "$temporary/$asset"; fi
	else
		install_dir=${CODE_OSS_INSTALL_DIR:-"$HOME/Applications"}
		bin_dir=${CODE_OSS_BIN_DIR:-"$HOME/.local/bin"}
		target="$install_dir/Code - OSS.app"
		[ ! -L "$target" ] || fail '설치 대상이 심볼릭 링크입니다. 실제 설치 경로를 지정하세요.'
		if ps -ax -o command= | awk -v app="$target/Contents/MacOS/Code - OSS" '$0 == app || index($0, app " ") == 1 { found = 1 } END { exit !found }'; then
			fail '설치 대상의 Code - OSS를 종료한 뒤 다시 실행하세요.'
		fi
		mkdir -p "$install_dir" "$bin_dir"
		if [ -e "$bin_dir/code-oss" ] && [ ! -L "$bin_dir/code-oss" ]; then fail 'code-oss 명령 위치에 기존 파일이 있어 덮어쓰지 않았습니다.'; fi
		stage=$(mktemp -d "$install_dir/.code-oss-install.XXXXXX")
		ditto -x -k "$temporary/$asset" "$stage"
		[ -f "$stage/Code - OSS.app/Contents/Info.plist" ] || fail '압축 파일에 Code - OSS.app이 없습니다.'
		codesign --verify --deep --strict "$stage/Code - OSS.app"
		if [ -e "$target" ]; then mv "$target" "$stage/previous.app"; fi
		mv "$stage/Code - OSS.app" "$target"
		ln -sfn "$target/Contents/Resources/app/bin/code" "$bin_dir/code-oss"
		printf '앱 설치 위치: %s\n' "$target"
		printf '터미널 명령: %s/code-oss\n' "$bin_dir"
	fi
	printf '설치 완료: Code - OSS %s\n' "$version"
}

# 파이프로 받는 스크립트가 완전히 읽힌 뒤 설치를 시작합니다.
main "$@"
