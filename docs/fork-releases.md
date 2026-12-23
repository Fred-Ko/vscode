# 빌드 다운로드와 설치

이 포크는 `main`에 push될 때 macOS ARM64와 Fedora x86_64 패키지를 만들고 [GitHub Releases](https://github.com/Fred-Ko/vscode/releases)에 게시합니다. PR을 `main`에 병합하면 같은 작업이 실행됩니다. Actions의 **포크 릴리즈**에서 수동 실행할 수도 있습니다.

## 한 줄 설치 또는 업데이트

```sh
curl -fsSL https://github.com/Fred-Ko/vscode/releases/latest/download/install.sh | sh
```

스크립트는 최신 릴리즈 태그를 먼저 확정하고, 같은 릴리즈의 패키지와 `SHA256SUMS`를 내려받아 검증한 뒤 설치합니다. 지원하지 않는 시스템이나 체크섬 불일치에서는 설치하지 않습니다. 개인 설정과 확장 폴더는 삭제하지 않습니다.

특정 릴리즈를 설치하려면 Releases 페이지의 태그를 지정합니다.

```sh
curl -fsSL https://github.com/Fred-Ko/vscode/releases/latest/download/install.sh | sh -s -- --version build-1-0123456789ab
```

위 태그는 형식 예시입니다. 실제 태그로 바꿔 실행합니다.

| 시스템 | 파일 | 설치 결과 |
| --- | --- | --- |
| Apple Silicon Mac | `vskode-macos-arm64.dmg` | 기존 위치 유지, 처음 설치 시 `/Applications` 우선, 명령은 `~/.local/bin/code` |
| Fedora x86_64 | `vskode-linux-x86_64.rpm` | `dnf`로 설치, `code` 명령과 앱 메뉴 등록 |

## macOS 설치와 업데이트

Mac의 터미널에서 위의 한 줄 명령을 실행하거나 DMG 안의 **Install or Update VSKode.command**를 두 번 클릭합니다. DMG의 설치 도구는 옆에 있는 서명된 앱을 사용하므로 오프라인에서도 동작합니다. 앱을 직접 드래그하면 설치 도구가 실행되지 않습니다.

- 설치 도구가 `/Applications`와 `~/Applications`를 확인합니다. 한 곳에만 설치되어 있으면 그 위치를 유지합니다. 처음 설치할 때는 `/Applications`에 쓰기 권한이 있으면 그곳에 설치하고, 없으면 `~/Applications`에 설치합니다.
- 두 곳 모두 같은 VSKode 서명으로 확인되면 `/Applications/VSKode.app`을 업데이트하고 사용자 폴더의 중복 앱을 `~/Library/Application Support/VSKode Backups/Previous.*/VSKode.app.backup`으로 옮깁니다. 복구하려면 이 백업을 별도 폴더로 복사한 뒤 이름을 `VSKode.app`으로 바꿉니다. 서명이 다르면 어느 쪽도 교체하지 않습니다.
- 설치 도구가 기존 Dock 아이콘, `code`와 Finder의 **Open in VSKode**를 갱신합니다. 다른 앱이 사용하는 명령이나 직접 만든 Finder 서비스는 보존합니다.
- 전용 인증서로 서명된 앱이 실행 중이면 정상 종료를 요청하고 교체가 끝나면 다시 엽니다. 저장 안내에서 취소하거나 60초 안에 종료되지 않으면 교체를 중단합니다. 별도 프로필이나 테스트 세션이 같은 실행 파일을 사용 중인 경우에도 해당 프로세스를 강제로 종료하지 않습니다. 종료 전에 터미널에서 따로 확인하려면 설치 명령 끝의 `sh`를 `sh -s -- --confirm-quit`으로 바꿉니다.

설치 위치를 직접 지정하려면 `VSKODE_INSTALL_DIR`를 사용합니다. 이 경우 기본 경로의 다른 앱을 정리하지 않습니다. CLI 경로는 `VSKODE_BIN_DIR`로 지정할 수 있습니다. 기본 CLI 경로가 `PATH`에 없다면 `~/.local/bin/code`로 실행하거나 해당 디렉터리를 `PATH`에 추가합니다.

이전 설치 스크립트의 `CODE_OSS_INSTALL_DIR`과 `CODE_OSS_BIN_DIR`도 인식합니다. macOS에서는 기존 명령 링크를 유지하며, Fedora에서는 배포자가 `Fred-Ko`인 이전 `code-oss` 패키지만 설치 스크립트가 `vskode`로 교체합니다.

터미널에서 `code .`으로 현재 폴더를 엽니다. macOS에서 다른 앱이 설치 대상의 `code` 명령을 이미 사용하면 설치를 중단하므로 `VSKODE_BIN_DIR`로 빈 경로를 지정합니다. Fedora에서는 다른 RPM이 `/usr/bin/code`를 소유하고 있으면 파일 충돌이 발생할 수 있습니다.

macOS 패키지는 VSKode 전용 인증서로 자체 서명하며 Apple 공증은 적용하지 않습니다. 처음 실행할 때 macOS의 보안 설정에서 실행 허용이 필요할 수 있습니다. Fedora에서는 RPM 설치를 위해 `sudo` 권한을 요청하며, 기존 RPM 설정의 서명 검사 정책을 변경하지 않습니다.

## macOS 키체인 접근

이전 임시 서명에 연결된 `VSKode Safe Storage` 항목에는 기존 빌드의 허용 조건이 남을 수 있습니다. [Apple의 접근 권한 안내](https://support.apple.com/ko-kr/guide/mac-help/kychn002/mac)에 따라 이 저장소에서 받은 VSKode가 요청한 것이 맞는지 확인하고 macOS 창에서 **항상 허용**을 선택합니다. **허용**은 해당 요청에만 적용됩니다. 설치 도구는 사용자의 키체인 접근 권한을 변경하지 않습니다. 로그인 키체인 암호는 해당 시스템 창에만 입력합니다. 키체인 항목을 지우거나 모든 앱에 접근을 허용할 필요가 없습니다.

[Electron의 저장소](https://www.electronjs.org/docs/latest/api/safe-storage)는 macOS 키체인을 사용합니다. [macOS의 코드 서명 정책](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)에 따라 이전 임시 서명은 빌드마다 달라지는 코드 해시로 앱을 식별했습니다. 이제 앱 식별자 `dev.vskode.app`과 서명 인증서를 함께 사용하므로 앱 내용이 바뀌어도 같은 앱으로 확인할 수 있습니다. 키체인이 잠겼거나 계정 암호가 바뀐 경우에는 macOS가 별도로 인증을 요청할 수 있습니다.

설치된 앱의 서명과 식별 조건은 다음 명령으로 확인합니다. 다른 위치에 설치한 경우 `app` 경로를 변경합니다.

```sh
app="/Applications/VSKode.app"
[ -d "$app" ] || app="$HOME/Applications/VSKode.app"
codesign --verify --deep --strict "$app"
codesign -d -r- "$app"
```

출력의 `designated` 조건에 `identifier "dev.vskode.app"`과 `certificate leaf`가 함께 표시됩니다. 두 릴리스의 이 조건은 동일해야 합니다.

## 파일을 직접 받아 설치

Mac에서는 DMG를 열고 **Install or Update VSKode.command**를 실행합니다. Fedora에서는 RPM을 받은 폴더에서 다음 명령으로 설치합니다.

```sh
sudo dnf install ./vskode-linux-x86_64.rpm
```

Linux에서는 `sha256sum --check SHA256SUMS`, macOS에서는 `shasum -a 256 --check SHA256SUMS`로 파일을 검증할 수 있습니다. 수동 검증 시에는 체크섬 목록에 있는 파일을 같은 폴더에 모두 내려받습니다.

## Open Remote SSH 서버

앱과 같은 커밋으로 macOS ARM64용 `vskode-reh-darwin-arm64.tar.gz`와 Linux x64용 `vskode-reh-linux-x64.tar.gz`를 빌드합니다. 릴리즈 워크플로는 앱을 빌드하기 전에 `product.json`의 `serverDownloadUrlTemplate`에 해당 릴리즈 태그와 `vskode-reh-${os}-${arch}.tar.gz`를 지정합니다. 따라서 다른 버전이 출시돼도 설치된 앱에 맞는 서버를 받습니다.

Open Remote SSH 0.6.2에서는 `remote.SSH.serverVersion`의 기본값인 `match`를 사용합니다. 사용자가 지정한 `remote.SSH.serverDownloadUrlTemplate`은 앱의 주소보다 우선합니다. 기존에 임시 주소를 설정했다면 해당 설정을 지워야 앱의 주소를 사용합니다.

워크플로는 확장과 동일하게 최상위 폴더 한 단계를 제거해 압축을 풀고, 실행 파일과 앱·서버의 커밋 및 버전 일치 여부를 확인합니다. Linux에서는 서버의 `--version`을 실행하고 Intel Mac 빌드 환경에서는 Node.js 바이너리의 ARM64 아키텍처를 검사합니다. 릴리즈 후에는 해당 커밋의 서버가 없는 호스트에서 SSH로 접속해 다운로드 주소와 원격 Extension Host 실행을 확인합니다.

## 릴리즈 구성과 실패 처리

빌드는 기존 VS Code의 플랫폼별 `vscode-darwin-arm64-min`, `vscode-linux-x64-min` 작업을 사용합니다. Linux 네이티브 모듈은 업스트림의 sysroot·컴파일러 설정으로 빌드합니다. Fedora RPM 정의는 `build/fork/vskode.spec`에 분리하며, RPM의 자동 의존성 계산을 사용하고 앱에 포함된 라이브러리는 시스템 패키지 의존성에서 제외합니다. 선택적인 Microsoft 네이티브 로그인 브로커의 Ubuntu 전용 바이너리는 RPM 자동 의존성 검사에서 제외합니다. 일반 앱 실행 의존성과 시스템 libcurl 요구는 유지합니다. Fedora 컨테이너에서 RPM 설치와 `code --version` 실행을 확인합니다.

두 플랫폼이 모두 성공해야 릴리즈를 공개합니다. 파일 업로드와 체크섬 생성이 끝날 때까지 초안 상태를 유지하며, 이미 공개한 같은 태그의 파일은 재실행으로 덮어쓰지 않습니다. 설치 스크립트와 앱 패키지 두 개, 원격 서버 두 개, 체크섬 파일을 함께 배포합니다. 실행 파일에는 빌드 대상 커밋이 기록됩니다.

macOS 앱은 `macos-26-intel`에서 ARM64로 교차 빌드합니다. 빌드 단계에서 `build/fork/test-macos-signing.sh`가 임시 인증서와 별도 키체인으로 서로 다른 두 테스트 앱의 접근 권한이 유지되는지 확인합니다. 실제 서명은 빌드와 분리된 `macos-26` 실행기에서 처리하고 서명과 DMG 무결성을 검사합니다. Linux 빌드는 `ubuntu-24.04` x86_64 러너에서 수행하고 Fedora에서 설치를 검증합니다. Windows, Intel Mac과 Linux ARM64 빌드는 생성하지 않습니다.

개별 사용자 프로필의 단축키 설정은 릴리즈에 포함하지 않습니다. 앱에 기본 등록된 터미널 확대·복원과 균등화 명령은 포함됩니다.


### macOS 서명 키 관리

- GitHub Actions의 `vskode-macos-signing` 환경은 이 저장소의 `main` 브랜치만 허용합니다. `VSKODE_CERTIFICATE_P12`에는 암호로 보호된 PKCS#12 파일을 Base64로 인코딩한 값이, `VSKODE_CERTIFICATE_PASSWORD`에는 이 파일의 암호가 들어 있습니다. 서명 단계만 두 값을 전달받으며 임시 키체인은 작업이 끝나면 삭제합니다.
- `build/fork/macos-signing.sha256`에는 공개 인증서의 DER 형식 SHA-256 지문만 보관합니다. 서명 키가 없거나 인증서 지문 또는 앱 식별 조건이 맞지 않으면 릴리스를 중단합니다. 코드 서명 도구가 `certificate leaf`에 표시하는 SHA-1 식별자와 이 SHA-256 지문은 형식이 다릅니다.
- 키를 잃어버리거나 교체하면 기존 키체인 접근을 다시 승인해야 할 수 있습니다. GitHub 환경의 비밀값은 등록 후 원문을 조회할 수 없습니다. 키를 교체해야 할 때만 두 비밀값과 공개 인증서 지문을 함께 갱신하고 키체인 전환 안내를 릴리스에 포함합니다.
