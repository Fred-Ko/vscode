#!/bin/bash
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root.
set +x
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

p12=${VSKODE_CERTIFICATE_P12:?macOS 서명 인증서가 없습니다.}
password=${VSKODE_CERTIFICATE_PASSWORD:?macOS 서명 인증서 암호가 없습니다.}
unset VSKODE_CERTIFICATE_P12 VSKODE_CERTIFICATE_PASSWORD

app=${1:?서명할 VSKode.app 경로가 필요합니다.}
identifier=dev.vskode.app
[[ -d "$app" && ! -L "$app" && "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == "$identifier" ]] || {
	echo 'VSKode 앱 식별자가 일치하지 않습니다.' >&2
	exit 1
}
expected=$(cat "$(dirname "$0")/macos-signing.sha256")
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 1

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/vskode-sign.XXXXXXXX")
keychain="$work/signing.keychain-db"
previous=()
registered=false
cleanup() {
	if "$registered"; then
		security list-keychains -d user -s "${previous[@]}" || true
	fi
	security delete-keychain "$keychain" >/dev/null 2>&1 || true
	rm -r "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Only the signing process gets access to the imported key. Never change the login keychain.
keychain_password=$(openssl rand -hex 32)
security list-keychains -d user > "$work/search-list"
while IFS= read -r item; do
	[[ -z "$item" ]] || previous+=("$item")
done < <(sed -E 's/^[[:space:]]*"//;s/"[[:space:]]*$//' "$work/search-list")

echo '서명 전용 임시 키체인을 준비합니다.'
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 1800 "$keychain"
# macOS 15 searches the user list for the private key even with codesign --keychain.
if [[ ${#previous[@]} -gt 0 ]]; then
	registered=true
	security list-keychains -d user -s "$keychain" "${previous[@]}"
fi
security unlock-keychain -p "$keychain_password" "$keychain"
printf '%s' "$p12" | base64 -D > "$work/identity.p12"
unset p12
echo '서명 인증서를 가져옵니다.'
security import "$work/identity.p12" -k "$keychain" -x -P "$password" -T /usr/bin/codesign >/dev/null
unset password
rm "$work/identity.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
unset keychain_password

echo '인증서 지문을 대조합니다.'
security find-certificate -p "$keychain" | openssl x509 -outform DER > "$work/leaf.der"
actual=$(shasum -a 256 "$work/leaf.der" | awk '{print $1}')
if [[ "$actual" != "$expected" ]]; then
	echo '서명 인증서가 변경되었습니다. 기존 키체인 접근 권한을 유지하려면 원래 인증서가 필요합니다.' >&2
	exit 1
fi

# Apple's codesign identity selector and certificate leaf requirement use the certificate's SHA-1.
identity=$(shasum -a 1 "$work/leaf.der" | awk '{print $1}')
if ! security find-identity -p codesigning "$keychain" | grep -i "$identity" >/dev/null; then
	echo '임시 키체인에서 서명용 개인 키를 찾을 수 없습니다.' >&2
	exit 1
fi
requirement="identifier \"$identifier\" and certificate leaf = H\"$identity\""
sign=(codesign --force --sign "$identity" --keychain "$keychain" --timestamp=none)
echo '앱과 내장 구성 요소를 서명합니다.'
# Keep the nested identifiers. Apply the app-specific requirement only to the outer bundle.
"${sign[@]}" --deep "$app"
"${sign[@]}" --requirements "=designated => $requirement" "$app"

codesign --verify --deep --strict "$app"
codesign --verify --strict -R "=$requirement" "$app"
codesign --display --extract-certificates="$work/signed-" "$app"
cmp "$work/leaf.der" "$work/signed-0"
# Checking only -R would accept a matching certificate even with a per-build cdhash in the DR.
designated=$(codesign --display -r- "$app" 2>&1 | sed -n 's/^designated => //p')
[[ -n "$designated" ]] || exit 1
csreq -r "=$requirement" -b "$work/expected.req"
csreq -r "=$designated" -b "$work/actual.req"
cmp "$work/expected.req" "$work/actual.req"
printf 'VSKode 서명 검증 완료 (%s)\n' "$actual"
