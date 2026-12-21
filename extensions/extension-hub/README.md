# Extension Hub

VSKode 데스크톱에 포함되는 확장 관리자입니다. 사용자가 직접 등록한 GitHub 릴리스, Forgejo, Open VSX, 호환 마켓플레이스와 로컬 VSIX를 관리합니다. 새 프로필의 등록 목록은 비어 있습니다. 별도 관리자 확장이나 스케줄러를 설치할 필요가 없습니다.

## GitHub 저장소 연결

1. 활동 표시줄에서 **Extension Hub**를 열고 **Add Source**를 선택합니다. 명령 팔레트에서 **Extension Hub: Open Extension Hub**를 실행해도 됩니다.
2. **GitHub Releases**를 선택합니다. 공개 저장소는 로그인 없이 사용할 수 있습니다. 비공개 저장소는 GitHub 계정으로 로그인하거나 **Add Access Token**으로 해당 저장소의 콘텐츠 읽기 권한이 있는 토큰을 등록합니다.
3. 목록에서 저장소를 선택하거나 `owner/repository`, 저장소 주소 또는 `https://github.com/owner/repository/releases/tag/v1.2.3-build.1` 형식의 릴리스 주소를 입력합니다. 릴리스 주소를 지정하면 처음에는 해당 태그를 사용하고 다음 검사부터는 선택한 채널의 새 릴리스를 찾습니다. **Stable**은 정식 릴리스만 조회하고 **Include Pre-Releases**는 미리보기 버전도 포함합니다.
4. 여러 확장이 있으면 원하는 VSIX를 선택합니다. 화면에 표시된 실제 확장 ID, 게시자, 버전, 의존 확장과 파일의 SHA-256을 확인한 다음 설치 방법을 선택합니다.

| 메뉴 | 동작 |
| --- | --- |
| **Install Only** | 선택한 빌드를 설치하고 앞으로는 수동으로 업데이트합니다. |
| **Install & Auto Update** | 설치하고 이 소스에서 제공할 새 빌드에도 자동 업데이트를 허용합니다. |
| **Track Only** | 소스와 최신 버전만 기록합니다. 설치하거나 이미 설치된 파일을 바꾸지 않습니다. |

GitHub Actions가 `publisher.name-1.2.3.vsix`처럼 일관된 이름으로 릴리스에 파일을 첨부하면 관리하기 쉽습니다. 플랫폼별 파일에는 `-darwin-arm64`, `-linux-x64`처럼 대상을 붙일 수 있습니다. 정식 릴리스의 `name-1.2.3-build.1.vsix`는 파일명에 붙은 빌드 번호와 확장 내부 버전 `1.2.3`을 구분합니다. 태그가 커밋별로 달라져도 패키지 버전과 릴리스·파일 식별자를 함께 비교합니다. 같은 버전을 다시 빌드하면 **new build**로 표시합니다. 소스 코드만 푸시해 놓은 상태에서는 설치 파일을 만들지 않습니다.

## 관리와 복구

- **Library**에서 이름, 확장 ID, 소스, 그룹을 검색합니다. 필터를 설정하면 **Update Filtered**가 화면에 남은 업데이트만 적용합니다. 사이드바에서도 여러 항목을 선택할 수 있습니다.
- **Manage**에서 에디터의 기존 확장 상세 화면을 열어 활성화하거나 비활성화합니다. **Disabled**는 설치되어 있지만 비활성화된 확장입니다. **Inactive**는 Hub에서 설치한 확장이 현재 프로필에서 사라진 상태입니다. 비활성화되었거나 제거된 항목을 자동으로 다시 설치하지 않습니다.
- **Update**는 현재 프로필에 설치된 버전을 기준으로 새 빌드를 적용합니다. **Reinstall**은 마지막으로 설치한 패키지를 캐시에서 다시 검증해 설치합니다. 버전 고정과 자동 업데이트 설정은 유지됩니다.
- 이미 실행 중인 확장에는 이전 코드가 남을 수 있습니다. **Restart Extensions**를 누르면 현재 창의 확장 호스트를 다시 시작해 설치와 제거를 반영합니다. 같은 버전의 파일을 교체한 경우에는 작업을 저장하고 **Reload Window**를 누릅니다.
- **Choose Version**으로 특정 빌드를 설치하면 해당 빌드가 고정됩니다. **Roll Back**은 보관된 패키지의 체크섬을 다시 확인한 뒤 이전 빌드로 돌아가 고정합니다. **Unpin Build**로 고정을 해제합니다. 관리 전에 설치했던 버전은 캐시에 없습니다.
- **Add Fallback**에서 대체 소스의 실제 패키지를 검사하고 우선순위를 정할 수 있습니다. 기본 소스 조회에 성공했지만 호환되는 파일이 없을 때만 대체 소스를 사용합니다. 영구적인 HTTPS 직접 링크는 쿼리 문자열 없이 `.vsix`로 끝나야 하며 서버가 `HEAD` 요청과 `ETag` 또는 `Last-Modified`를 지원해야 합니다.
- **Pause Source**는 해당 소스 조회를 중단합니다. **Stop Managing**과 **Uninstall**은 여러 항목을 선택해도 별도 확인 없이 바로 실행됩니다. **Stop Managing**은 설치된 확장을 유지하고 관리 목록과 패키지 캐시에서 해당 항목을 제거합니다. **Uninstall**은 확장을 삭제하고 소스 등록은 유지하며 자동 업데이트를 끕니다.
- **Sources**에서 기존 확장을 등록하거나 설정을 가져오고 내보냅니다. **Import VSIX Manager**는 사용자 설정에서 지원되는 소스와 그룹을 읽습니다. 대체 후보는 첫 항목만 제안하고 이전 토큰과 예약 작업은 복사하지 않습니다. 이전에 비활성화된 항목은 추적만 할 수 있습니다.
- 로컬 패키지는 사이드바에 놓거나 파일을 선택합니다. 디렉터리는 바로 아래 하위 폴더까지 검사합니다. 자동 업데이트는 신뢰할 수 있는 사용자가 쓰는 경로에서만 사용하세요.
- 원격 창에서는 호스트를 혼동하지 않도록 자동 업데이트와 로컬 패키지 변경을 중단합니다. **Install on Remote Host**로 에디터의 원격 설치 선택기를 엽니다. 원격별 자동 배포는 지원하지 않습니다.
- **Activity**와 **Show Log**에서 설치 이력과 오류를 확인할 수 있습니다. 에디터가 다시 로드를 요청하면 작업을 저장한 후 적용합니다.

## 동작 설정

| 설정 | 기본값 | 적용 범위 |
| --- | --- | --- |
| `extensionHub.autoCheck` | `true` | 시작 시 검사 주기가 지났는지 확인하고 이후 주기적으로 검사합니다. |
| `extensionHub.autoUpdate` | `true` | 개별 소스에서 허용한 자동 업데이트에만 적용됩니다. |
| `extensionHub.checkIntervalMinutes` | `360` | 백그라운드 검사 간격입니다. 15분부터 7일까지 설정할 수 있습니다. |
| `extensionHub.schedule` | 빈 문자열 | 분, 시, 일, 월, 요일 순서의 숫자 기반 Cron 표현식을 지정하면 일반 주기를 대체합니다. `0 9 * * 1-5`는 편집기가 실행 중인 평일 오전 9시입니다. |
| `extensionHub.requestIntervalMs` | `0` | 동일한 서버로 보내는 요청 사이의 최소 간격을 밀리초로 지정합니다. |
| `extensionHub.cacheVersions` | `3` | 현재 빌드와 별도로 보관할 이전 패키지 수입니다. |
| `extensionHub.notifications` | `true` | 백그라운드에서 확인하거나 적용한 업데이트를 알립니다. |

설정은 에디터 전체에 적용하며 소스와 보관 파일은 프로필의 확장 저장소에 둡니다. 등록한 토큰은 에디터의 Secret Storage에만 저장합니다. 다운로드 주소가 다른 호스트로 리디렉션되면 인증 헤더를 제거합니다. VSIX는 256MB까지 허용합니다. ZIP 구조와 파일별 CRC, 두 매니페스트의 확장 ID 및 버전, 플랫폼과 에디터 호환성을 검사합니다. 배포처에서 SHA-256을 제공하면 파일과 대조합니다. 파일 해시는 게시자 서명을 대신하지 않습니다.

## 개발과 검증

설치와 삭제에는 기존 Workbench 명령을 사용합니다. 오프라인에서도 설치된 확장을 열 수 있도록 `_extensions.manage`를 사용하고 사용할 수 없으면 확장 ID 검색으로 전환합니다.

공개 API인 `vscode.extensions.getExtension`은 확장 호스트가 불러온 버전을 반환합니다. 실행 중인 확장을 교체하거나 제거하면 현재 프로필의 설치 목록과 달라질 수 있습니다. VSKode 데스크톱의 `src/vs/workbench/contrib/extensions/electron-browser/extensionHub.ts`에 두 명령을 등록했습니다. `_extensionHub.getInstalled`는 요청한 확장 ID의 로컬 설치 상태를 읽습니다. `_extensionHub.restartExtensions`는 기본 확장 화면에서 사용하는 `updateRunningExtensions`로 설치와 제거를 반영합니다.

업스트림 변경 후에는 이벤트로 활성화되는 테스트 확장을 업데이트하고, 이전 코드가 실행 중이어도 설치 버전과 업데이트 수가 바로 바뀌는지 확인합니다. 확장 호스트를 다시 시작한 뒤 새 코드가 실행되고 상세 화면이 하나만 열리는지 확인합니다. 제거 후에는 해당 코드가 실행되지 않아야 합니다. 동일 버전으로 다시 빌드한 파일은 창을 다시 로드한 뒤 새 코드가 실행되는지 확인합니다.

저장소 루트에서 의존성을 준비한 후 다음 명령을 실행합니다.

```sh
pnpm --dir extensions/extension-hub run test
node extensions/extension-hub/esbuild.mts
```

확장 호스트 검증은 비어 있는 임시 프로필에서 수행합니다.

```sh
profile="$(mktemp -d)"
code --user-data-dir="$profile/user" --extensions-dir="$profile/extensions" \
  --extensionDevelopmentPath="$PWD/extensions/extension-hub" \
  --extensionTestsPath="$PWD/extensions/extension-hub/test/host.cjs"
```
