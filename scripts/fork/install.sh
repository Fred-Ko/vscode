#!/bin/sh
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root.
set -eu

fail() { printf '오류: %s\n' "$*" >&2; exit 1; }
fetch() { curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --proto '=https' --proto-redir '=https' "$@"; }

# Keep the DMG and the command-line installer on one installation, including migrations from the user folder.
mac_paths() {
	system_dir=/Applications
	user_dir=$HOME/Applications
	install_dir=${VSKODE_INSTALL_DIR:-${CODE_OSS_INSTALL_DIR:-}}
	bin_dir=${VSKODE_BIN_DIR:-${CODE_OSS_BIN_DIR:-"$HOME/.local/bin"}}
	alternate=
	duplicate=
	if [ -z "$install_dir" ]; then
		if [ -e "$system_dir/VSKode.app" ] || [ -L "$system_dir/VSKode.app" ]; then
			install_dir=$system_dir
		elif [ -e "$user_dir/VSKode.app" ] || [ -e "$user_dir/Code - OSS.app" ] || [ ! -w "$system_dir" ]; then
			install_dir=$user_dir
		else
			install_dir=$system_dir
		fi
		if [ "$install_dir" = "$system_dir" ]; then
			alternate="$user_dir/VSKode.app"
		else
			alternate="$system_dir/VSKode.app"
		fi
		if [ -e "$alternate" ] || [ -L "$alternate" ]; then
			[ ! -L "$alternate" ] && [ -d "$alternate" ] && [ -O "$alternate" ] || fail '다른 설치본의 종류 또는 소유자를 확인하세요.'
			duplicate=$alternate
		fi
	fi
	destination="$install_dir/VSKode.app"
	target=$destination
	executable=VSKode
	[ ! -L "$destination" ] || fail 'VSKode.app 설치 대상이 심볼릭 링크입니다.'
	if [ ! -e "$target" ] && [ -d "$install_dir/Code - OSS.app" ]; then
		target="$install_dir/Code - OSS.app"
		executable='Code - OSS'
	fi
	[ ! -L "$target" ] || fail '설치 대상이 심볼릭 링크입니다. 실제 설치 경로를 지정하세요.'
	if [ "$target" = "$destination" ] && [ -e "$target" ]; then
		bundle_id=$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist" 2>/dev/null || true)
		[ "$bundle_id" = dev.vskode.app ] || fail '기존 앱의 식별자가 VSKode와 다릅니다. 설치 경로를 확인하세요.'
	fi
	mkdir -p "$install_dir" "$bin_dir"
	[ -w "$install_dir" ] && [ -w "$bin_dir" ] || fail '기존 앱 또는 명령 경로에 쓰기 권한이 없습니다.'
	cli="$destination/Contents/Resources/app/bin/code"
	legacy_cli="$install_dir/Code - OSS.app/Contents/Resources/app/bin/code"
	if [ -e "$bin_dir/code" ] || [ -L "$bin_dir/code" ]; then
		known_cli "$bin_dir/code" || fail 'code 명령이 이미 사용 중입니다. VSKODE_BIN_DIR로 다른 경로를 지정하세요.'
	fi
}

known_cli() {
	[ -L "$1" ] || return 1
	link=$(readlink "$1") || return 1
	[ "$link" = "$cli" ] || [ "$link" = "$legacy_cli" ] ||
		{ [ -n "$alternate" ] && [ "$link" = "$alternate/Contents/Resources/app/bin/code" ]; }
}

# Match the release signing identity before touching another installation or using an offline DMG.
signed_vskode() {
	[ -d "$1" ] && [ ! -L "$1" ] && [ -x "$1/Contents/Resources/app/bin/code" ] || return 1
	codesign --verify --deep --strict "$1" || return 1
	codesign --verify --strict -R '=identifier "dev.vskode.app" and certificate leaf = H"010f95277c99ff4f6a9e97f5aa46f446b65b9558"' "$1" || return 1
}

refresh_mac_shortcuts() {
	register=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
	if [ -x "$register" ]; then
		"$register" -f "$destination" || printf 'Launch Services에 앱을 등록하지 못했습니다.\n' >&2
	fi
	# Refresh the bookmark as well as the URL. A bookmark can follow the old bundle to its backup.
	if ! changed=$(osascript -l JavaScript - "$destination" "$alternate" <<'JAVASCRIPT'
ObjC.import('AppKit');
function run([destination, alternate]) {
	const prefs = $.NSUserDefaults.alloc.initWithSuiteName('com.apple.dock');
	const current = prefs.objectForKey('persistent-apps');
	if (current.isNil()) return 0;
	const tiles = current.mutableCopy;
	const url = $.NSURL.fileURLWithPathIsDirectory(destination, true);
	const bookmark = url.bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(0, undefined, undefined, undefined);
	let changed = 0;
	for (let i = 0; i < Number(tiles.count); ++i) {
		const tile = tiles.objectAtIndex(i).mutableCopy;
		const data = tile.objectForKey('tile-data');
		if (data.isNil() || ObjC.unwrap(data.objectForKey('bundle-identifier')) !== 'dev.vskode.app') continue;
		const file = data.objectForKey('file-data');
		if (file.isNil()) continue;
		const text = ObjC.unwrap(file.objectForKey('_CFURLString'));
		if (typeof text !== 'string' || !text.startsWith('file:')) continue;
		const path = ObjC.unwrap($.NSURL.URLWithString(text).path);
		if (path !== destination && (!alternate || path !== alternate)) continue;
		if (changed) {
			tiles.removeObjectAtIndex(i--);
			continue;
		}
		const updated = data.mutableCopy;
		const location = file.mutableCopy;
		location.setObjectForKey(url.absoluteString, '_CFURLString');
		updated.setObjectForKey(location, 'file-data');
		if (bookmark.isNil()) updated.removeObjectForKey('book');
		else updated.setObjectForKey(bookmark, 'book');
		tile.setObjectForKey(updated, 'tile-data');
		tiles.replaceObjectAtIndexWithObject(i, tile);
		changed++;
	}
	if (changed) {
		prefs.setObjectForKey(tiles, 'persistent-apps');
		if (!prefs.synchronize) throw Error('Dock 설정을 저장하지 못했습니다.');
	}
	return changed;
}
JAVASCRIPT
	); then
		printf 'Dock의 기존 항목을 갱신하지 못했습니다.\n' >&2
	elif [ "${changed:-0}" -gt 0 ]; then
		killall -u "$(id -un)" Dock >/dev/null 2>&1 || true
	fi
}

running_app_pids() {
	processes=$(ps -axww -o pid= -o command=) || fail '실행 중인 앱을 확인하지 못했습니다.'
	printf '%s\n' "$processes" | awk -v app="$target/Contents/MacOS/$executable" -v other="${duplicate:+$duplicate/Contents/MacOS/VSKode}" '
		{ pid = $1; command = $0; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", command) }
		command == app || index(command, app " ") == 1 || (other && (command == other || index(command, other " ") == 1)) {
			if (command ~ / --(user-data-dir|extensionDevelopmentPath|extensionTestsPath)([= ]|$)/) exit 2
			print pid
		}
	' || fail '별도 프로필 또는 테스트용 VSKode가 실행 중입니다. 해당 앱을 종료한 뒤 다시 실행하세요.'
}

confirm_app_exit() {
	if ! ( : <>/dev/tty ) 2>/dev/null; then
		fail '종료 여부를 확인할 터미널이 없습니다. 설치 대상의 VSKode를 종료한 뒤 다시 실행하세요.'
	fi
	exec 3<>/dev/tty
	printf 'VSKode가 실행 중입니다. 종료하고 업데이트할까요? [y/N] ' >&3
	answer=
	IFS= read -r answer <&3 || answer=
	exec 3>&-
	exec 3<&-
	case "$answer" in
		y|Y|[yY][eE][sS]|예|네) ;;
		*) printf '설치를 취소했습니다. 기존 앱을 유지합니다.\n'; exit 0 ;;
	esac
}

quit_for_update() {
	app_pids=$(running_app_pids)
	[ -n "$app_pids" ] || return 0
	if [ "$confirm_quit" = yes ]; then confirm_app_exit; fi
	printf '앱의 정상 종료를 기다립니다. 저장 안내가 표시되면 처리해 주세요.\n'
	# Confirm each PID still belongs to the intended bundle. Never force quit or dismiss save prompts.
	if ! osascript -l JavaScript - "$target" "$duplicate" $app_pids <<'JAVASCRIPT'
ObjC.import('AppKit');
function run(args) {
	const paths = args.slice(0, 2);
	for (const pid of args.slice(2)) {
		const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid));
		if (app.isNil()) continue;
		if (!paths.includes(ObjC.unwrap(app.bundleURL.path)) || !app.terminate) {
			throw new Error('앱이 변경되었거나 정상 종료 요청이 거부되었습니다.');
		}
	}
}
JAVASCRIPT
	then
		fail '앱에 정상 종료를 요청하지 못했습니다. 기존 앱을 유지합니다.'
	fi
	quit_wait_seconds=0
	app_pids=$(running_app_pids)
	while [ -n "$app_pids" ]; do
		[ "$quit_wait_seconds" -lt 60 ] || fail '앱 종료가 완료되지 않았습니다. 저장 안내나 종료 취소 여부를 확인한 뒤 다시 실행하세요. 기존 앱을 유지합니다.'
		sleep 1
		quit_wait_seconds=$((quit_wait_seconds + 1))
		app_pids=$(running_app_pids)
	done
	reopen=yes
}

copy_legacy_directory() {
	source_dir=$1
	new_dir=$2
	if [ ! -d "$source_dir" ] || [ -e "$new_dir" ] || [ -L "$new_dir" ]; then
		return 0
	fi

	# 복사를 마친 디렉터리만 공개해 중단 후 재시도할 수 있게 합니다.
	staging_profile=$(mktemp -d "${new_dir%/*}/.vskode-migration.XXXXXX")
	cp -Rp "$source_dir" "$staging_profile/data"
	mv "$staging_profile/data" "$new_dir"
	rmdir "$staging_profile"
	staging_profile=
}

migrate_profile() {
	config_root=$1
	if [ -d "$config_root/Code - OSS/User" ] && [ ! -L "$config_root/VSKode" ]; then
		mkdir -p "$config_root/VSKode"
		copy_legacy_directory "$config_root/Code - OSS/User" "$config_root/VSKode/User"
	fi
	copy_legacy_directory "$HOME/.vscode-oss" "$HOME/.vskode"
	copy_legacy_directory "$HOME/.vscode-oss-shared" "$HOME/.vskode-shared"
}

install_finder_service() {
	services="$HOME/Library/Services"
	workflow="$services/Open in VSKode.workflow"
	if [ -e "$workflow" ] || [ -L "$workflow" ]; then
		if [ -L "$workflow" ] || [ ! -f "$workflow/Contents/.vskode-managed" ]; then
			printf '기존 사용자 서비스 유지: %s\n' "$workflow"
			return 0
		fi
	fi
	mkdir -p "$services"
	service_stage=$(mktemp -d "$services/.vskode-service.XXXXXX")
	contents="$service_stage/new.workflow/Contents"
	mkdir -p "$contents"
	touch "$contents/.vskode-managed"
	ln -s "$destination/Contents/Resources/app/bin/code" "$contents/cli"
	cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.vskode.finder.open</string>
  <key>CFBundleName</key><string>Open in VSKode</string>
  <key>CFBundlePackageType</key><string>BNDL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>NSServices</key><array><dict>
    <key>NSMenuItem</key><dict><key>default</key><string>Open in VSKode</string></dict>
    <key>NSMessage</key><string>runWorkflowAsService</string>
    <key>NSRequiredContext</key><dict><key>NSApplicationIdentifier</key><string>com.apple.finder</string></dict>
    <key>NSSendFileTypes</key><array><string>public.folder</string><string>public.directory</string></array>
  </dict></array>
</dict></plist>
PLIST
	cat > "$contents/document.wflow" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>AMDocumentVersion</key><string>2</string>
  <key>actions</key><array><dict><key>action</key><dict>
    <key>ActionBundlePath</key><string>/System/Library/Automator/Run Shell Script.action</string>
    <key>ActionName</key><string>Run Shell Script</string>
    <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
    <key>Class Name</key><string>RunShellScriptAction</string>
    <key>UUID</key><string>03E08DBF-B3DA-4BBA-B667-059F52733B31</string>
    <key>AMAccepts</key><dict>
      <key>Container</key><string>List</string>
      <key>Types</key><array><string>com.apple.cocoa.path</string></array>
    </dict>
    <key>ActionParameters</key><dict>
      <key>inputMethod</key><integer>1</integer>
      <key>shell</key><string>/bin/sh</string>
      <key>COMMAND_STRING</key><string>set -e
for folder in "$@"; do
    if [ -d "$folder" ]; then
        "$HOME/Library/Services/Open in VSKode.workflow/Contents/cli" --new-window "$folder"
    fi
done</string>
    </dict>
  </dict></dict></array>
  <key>connectors</key><dict/>
  <key>workflowMetaData</key><dict>
    <key>serviceApplicationBundleID</key><string>com.apple.finder</string>
    <key>serviceApplicationPath</key><string>/System/Library/CoreServices/Finder.app</string>
    <key>serviceInputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject.folder</string>
    <key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key><false/>
    <key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict></plist>
PLIST
	if [ -d "$workflow" ]; then mv "$workflow" "$service_stage/previous.workflow"; fi
	if ! mv "$service_stage/new.workflow" "$workflow"; then
		if [ -d "$service_stage/previous.workflow" ]; then mv "$service_stage/previous.workflow" "$workflow"; fi
		return 1
	fi
	rm -rf "$service_stage"
	if [ -x /System/Library/CoreServices/pbs ]; then
		/System/Library/CoreServices/pbs -update || true
	fi
}

download_release() {
	command -v curl >/dev/null 2>&1 || fail 'curl이 필요합니다.'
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
	printf 'VSKode %s 다운로드 중…\n' "$version"
	fetch "$base_url/SHA256SUMS" --output "$temporary/SHA256SUMS"
	checksum_for() {
		awk -v name="$1" '$2 == name { print $1 }' "$temporary/SHA256SUMS"
	}
	expected=$(checksum_for "$asset")
	if [ -z "$expected" ] && [ "$platform" = macos ]; then
		asset=vskode-macos-arm64.zip
		expected=$(checksum_for "$asset")
	fi
	if [ -z "$expected" ]; then
		# 이름 변경 전 릴리즈도 --version으로 설치할 수 있습니다.
		asset="code-oss-${asset#vskode-}"
		expected=$(checksum_for "$asset")
	fi
	[ "${#expected}" -eq 64 ] || fail '릴리즈 체크섬이 없거나 중복되었습니다.'
	case "$expected" in *[!a-fA-F0-9]*) fail '릴리즈 체크섬 형식이 올바르지 않습니다.' ;; esac
	fetch "$base_url/$asset" --output "$temporary/$asset"
	if [ "$hash_command" = shasum ]; then actual=$(shasum -a 256 "$temporary/$asset" | awk '{ print $1 }')
	else actual=$(sha256sum "$temporary/$asset" | awk '{ print $1 }'); fi
	[ "$actual" = "$expected" ] || fail '다운로드 파일의 SHA-256이 일치하지 않아 설치하지 않았습니다.'
}

main() {
	version=latest
	confirm_quit=no
	reopen=no
	offline_app=
	if [ "${0##*/}" = 'Install or Update VSKode.command' ]; then
		offline_app="$(CDPATH= cd -P "$(dirname "$0")" && pwd)/VSKode.app"
	fi
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--version) [ "$#" -ge 2 ] || fail '--version 뒤에 릴리즈 태그를 지정하세요.'; version=$2; shift 2 ;;
			--confirm-quit) confirm_quit=yes; shift ;;
			-h|--help)
				printf '%s\n' '사용법: sh install.sh [--version 릴리즈태그] [--confirm-quit]' '지원: macOS ARM64, Fedora x86_64(dnf)' 'macOS 기존 경로 유지, 명령: ~/.local/bin/code' '설치 경로 변경: VSKODE_INSTALL_DIR, VSKODE_BIN_DIR'
				return ;;
			*) fail "알 수 없는 옵션: $1" ;;
		esac
	done
	case "$version" in ''|*[!A-Za-z0-9._-]*) fail '올바른 릴리즈 태그를 지정하세요.' ;; esac
	case "$(uname -s):$(uname -m)" in
		Darwin:arm64) platform=macos; asset=vskode-macos-arm64.dmg ;;
		Linux:x86_64)
			platform=fedora; asset=vskode-linux-x86_64.rpm
			command -v dnf >/dev/null 2>&1 || fail 'Linux에서는 Fedora의 dnf가 필요합니다.' ;;
		*) fail 'macOS ARM64와 Fedora x86_64만 지원합니다.' ;;
	esac
	temporary=$(mktemp -d "${TMPDIR:-/tmp}/vskode-install.XXXXXX")
	stage=
	target=
	staging_profile=
	mount_dir=
	cleanup() {
		if [ -n "$staging_profile" ]; then rm -rf "$staging_profile"; fi
		if [ -n "$stage" ]; then
			if [ -d "$stage/previous.app" ] && [ ! -e "$destination" ] && [ ! -e "$target" ]; then
				mv "$stage/previous.app" "$target" || return 1
			fi
			rm -rf "$stage"
		fi
		if [ "$reopen" = yes ] && [ -d "$target" ]; then open "$target" || true; fi
		if [ -n "$mount_dir" ]; then hdiutil detach "$mount_dir" || return 1; fi
		rm -rf "$temporary"
	}
	trap cleanup EXIT
	trap 'exit 1' HUP INT TERM
	if [ -n "$offline_app" ]; then
		[ "$platform" = macos ] || fail 'DMG 설치 도구는 macOS용입니다.'
		[ ! -L "$offline_app" ] && [ -d "$offline_app" ] || fail '같은 폴더에 VSKode.app이 없습니다.'
		version=DMG
	else
		download_release
	fi

	if [ "$platform" = fedora ]; then
		set -- install "$temporary/$asset"
		# Only migrate an RPM published by this fork, never an unrelated Code OSS package.
		if [ "$(rpm -qp --qf '%{NAME}' "$temporary/$asset" 2>/dev/null || true)" = vskode ] &&
			[ "$(rpm -q --qf '%{VENDOR}' code-oss 2>/dev/null || true)" = Fred-Ko ]; then
			set -- swap code-oss "$temporary/$asset"
		fi
		if [ "$(id -u)" -eq 0 ]; then dnf --assumeyes "$@"
		else command -v sudo >/dev/null 2>&1 || fail 'RPM 설치에 sudo가 필요합니다.'; sudo dnf --assumeyes "$@"; fi
		migrate_profile "${XDG_CONFIG_HOME:-$HOME/.config}"
	else
		mac_paths
		stage=$(mktemp -d "$install_dir/.vskode-install.XXXXXX")
		if [ -n "$offline_app" ]; then
			ditto "$offline_app" "$stage/VSKode.app"
		elif [ "${asset##*.}" = dmg ]; then
			mount_point="$temporary/mount"
			mkdir "$mount_point"
			hdiutil attach "$temporary/$asset" -readonly -nobrowse -mountpoint "$mount_point"
			mount_dir="$mount_point"
			ditto "$mount_dir/VSKode.app" "$stage/VSKode.app"
			hdiutil detach "$mount_dir"
			mount_dir=
		else
			ditto -x -k "$temporary/$asset" "$stage"
		fi
		if [ ! -d "$stage/VSKode.app" ] && [ -d "$stage/Code - OSS.app" ]; then
			mv "$stage/Code - OSS.app" "$stage/VSKode.app"
		fi
		[ -f "$stage/VSKode.app/Contents/Info.plist" ] || fail '설치 파일에 VSKode.app이 없습니다.'
		if [ -z "$offline_app" ] && [ "${asset##*.}" = zip ]; then
			codesign --verify --deep --strict "$stage/VSKode.app"
			confirm_quit=yes
		else
			signed_vskode "$stage/VSKode.app" || fail 'VSKode 앱의 서명 또는 식별자가 올바르지 않습니다.'
		fi
		if [ -n "$duplicate" ]; then
			signed_vskode "$target" && signed_vskode "$duplicate" || fail '두 설치본의 VSKode 서명을 확인할 수 없어 기존 앱을 유지합니다.'
			backup_root="$HOME/Library/Application Support/VSKode Backups"
			mkdir -p "$backup_root"
			[ -w "$backup_root" ] || fail '중복 앱을 백업할 수 없습니다.'
		elif [ -d "$target" ] && ! signed_vskode "$target" 2>/dev/null; then
			# Older installations may predate the dedicated signing certificate.
			confirm_quit=yes
		fi
		quit_for_update
		migrate_profile "$HOME/Library/Application Support"
		app_pids=$(running_app_pids)
		[ -z "$app_pids" ] || fail 'VSKode가 다시 실행되어 설치를 중단했습니다.'
		if [ -e "$target" ]; then mv "$target" "$stage/previous.app"; fi
		mv "$stage/VSKode.app" "$destination"
		# Packaged bundles can have the same reproducible timestamp across releases.
		touch "$destination"
		ln -sfn "$cli" "$bin_dir/code"
		if known_cli "$bin_dir/code-oss"; then
			ln -sfn "$cli" "$bin_dir/code-oss"
		fi
		install_finder_service
		if [ -n "$duplicate" ]; then
			backup_dir=$(mktemp -d "$backup_root/Previous.XXXXXX")
			mv "$duplicate" "$backup_dir/VSKode.app.backup"
			printf '중복 설치본 백업 위치: %s\n' "$backup_dir/VSKode.app.backup"
		fi
		refresh_mac_shortcuts
		if [ "$reopen" = yes ]; then
			reopen=no
			open "$destination" || fail '업데이트한 VSKode를 열지 못했습니다.'
		fi
		printf '앱 설치 위치: %s\n' "$destination"
		printf '터미널 명령: %s/code\n' "$bin_dir"
	fi
	printf '설치 완료: VSKode %s\n' "$version"
}

# 파이프로 받는 스크립트가 완전히 읽힌 뒤 설치를 시작합니다.
main "$@"
