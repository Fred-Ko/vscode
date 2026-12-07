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
| Apple Silicon Mac | `code-oss-macos-arm64.zip` | `~/Applications/Code - OSS.app`, `~/.local/bin/code-oss` |
| Fedora x86_64 | `code-oss-linux-x86_64.rpm` | `dnf`로 설치, `code-oss` 명령과 앱 메뉴 등록 |

macOS 설치 경로는 `CODE_OSS_INSTALL_DIR`, CLI 경로는 `CODE_OSS_BIN_DIR`로 지정할 수 있습니다. 기본 CLI 경로가 `PATH`에 없다면 `~/.local/bin/code-oss`로 실행하거나 해당 디렉터리를 `PATH`에 추가합니다. 업데이트할 앱이 실행 중이면 앱을 종료하고 설치 명령을 다시 실행합니다.

macOS 패키지는 로컬 서명만 적용하며 Apple 공증은 적용하지 않습니다. 처음 실행할 때 macOS의 보안 설정에서 실행 허용이 필요할 수 있습니다. Fedora에서는 RPM 설치를 위해 `sudo` 권한을 요청하며, 기존 RPM 설정의 서명 검사 정책을 변경하지 않습니다.

## 파일을 직접 받아 설치

Mac에서는 ZIP을 풀고 앱을 Applications 폴더로 옮깁니다. Fedora에서는 RPM을 받은 폴더에서 다음 명령으로 설치합니다.

```sh
sudo dnf install ./code-oss-linux-x86_64.rpm
```

Linux에서는 `sha256sum --check SHA256SUMS`, macOS에서는 `shasum -a 256 --check SHA256SUMS`로 파일을 검증할 수 있습니다. 수동 검증 시에는 체크섬 목록에 있는 파일을 같은 폴더에 모두 내려받습니다.

## 릴리즈 구성과 실패 처리

빌드는 기존 VS Code의 플랫폼별 `vscode-darwin-arm64-min`, `vscode-linux-x64-min` 작업을 사용합니다. Linux 네이티브 모듈은 업스트림의 sysroot·컴파일러 설정으로 빌드합니다. Fedora RPM 정의는 `build/fork/code-oss.spec`에 분리하며, RPM의 자동 의존성 계산을 사용하고 앱에 포함된 라이브러리는 시스템 패키지 의존성에서 제외합니다. 선택적인 Microsoft 네이티브 로그인 브로커의 Ubuntu 전용 바이너리는 RPM 자동 의존성 검사에서 제외합니다. 일반 앱 실행 의존성과 시스템 libcurl 요구는 유지합니다. Fedora 컨테이너에서 RPM 설치와 `code-oss --version` 실행을 확인합니다.

두 플랫폼이 모두 성공해야 릴리즈를 공개합니다. 파일 업로드와 체크섬 생성이 끝날 때까지 초안 상태를 유지하며, 이미 공개한 같은 태그의 파일은 재실행으로 덮어쓰지 않습니다. 설치 스크립트와 두 패키지, 체크섬 파일을 함께 배포합니다. 실행 파일에는 빌드 대상 커밋이 기록됩니다.

macOS 네이티브 ARM64 러너는 [GitHub 러너 문서](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)에 따라 `macos-15`를 사용합니다. Linux 빌드는 `ubuntu-24.04` x86_64 러너에서 수행하고 Fedora에서 설치를 검증합니다. Windows, Intel Mac과 Linux ARM64 빌드는 생성하지 않습니다.

개별 사용자 프로필의 단축키 설정은 릴리즈에 포함하지 않습니다. 앱에 기본 등록된 터미널 확대·복원과 균등화 명령은 포함됩니다.
