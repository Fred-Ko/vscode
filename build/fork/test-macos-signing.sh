#!/bin/bash
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

base=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/vskode-sign-test.XXXXXXXX")
keychain="$work/test.keychain-db"
cleanup() {
	security delete-keychain "$keychain" >/dev/null 2>&1 || true
	rm -r "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Use a throwaway certificate, never the release key or the user's saved items.
security create-keychain -p "$(openssl rand -hex 32)" "$keychain"
cat > "$work/certificate.conf" <<'CONF'
[req]
prompt = no
distinguished_name = subject
x509_extensions = signing
[subject]
CN = VSKode temporary test
[signing]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF
VSKODE_CERTIFICATE_PASSWORD=$(openssl rand -hex 32)
export VSKODE_CERTIFICATE_PASSWORD
openssl req -new -x509 -newkey rsa:2048 -sha256 -days 2 -config "$work/certificate.conf" \
	-passout env:VSKODE_CERTIFICATE_PASSWORD -keyout "$work/key.pem" -out "$work/cert.pem" 2>"$work/req.log"
VSKODE_CERTIFICATE_P12=$(openssl pkcs12 -export -in "$work/cert.pem" -inkey "$work/key.pem" \
	-passin env:VSKODE_CERTIFICATE_PASSWORD -passout env:VSKODE_CERTIFICATE_PASSWORD | base64)
export VSKODE_CERTIFICATE_P12
cp "$base/sign-macos.sh" "$work/"
openssl x509 -in "$work/cert.pem" -outform DER | shasum -a 256 | awk '{print $1}' > "$work/macos-signing.sha256"

for version in 1 2; do
	app="$work/$version/VSKode.app"
	mkdir -p "$app/Contents/MacOS"
	plist="$app/Contents/Info.plist"
	plutil -create xml1 "$plist"
	plutil -insert CFBundleIdentifier -string dev.vskode.app "$plist"
	plutil -insert CFBundleExecutable -string VSKode "$plist"
	plutil -insert CFBundlePackageType -string APPL "$plist"
	plutil -insert CFBundleVersion -string "$version" "$plist"
	clang -DBUILD_NUMBER="$version" -Wno-deprecated-declarations -framework Security \
		"$base/test-keychain.c" -o "$app/Contents/MacOS/VSKode"
	bash "$work/sign-macos.sh" "$app"
done
first="$work/1/VSKode.app/Contents/MacOS/VSKode"
second="$work/2/VSKode.app/Contents/MacOS/VSKode"
if cmp -s "$first" "$second"; then
	echo '테스트용 앱이 서로 다른 빌드여야 합니다.' >&2
	exit 1
fi
"$first" "$keychain" create
"$second" "$keychain" read
# The same identifier by itself must not grant access.
codesign --force --sign - "$work/2/VSKode.app"
"$second" "$keychain" deny
