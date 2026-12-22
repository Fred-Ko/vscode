# VSKode

[VS Code 공식 업스트림](https://github.com/microsoft/vscode)의 업데이트를 꾸준히 반영하면서 **개인 작업에 필요한 편의 기능만 최소한으로 추가하는 포크**입니다.

[설치](#설치) · [터미널](#터미널) · [AI 도구](#codex와-claude-code) · [편집기·탐색기](#편집기와-탐색기)

## 설치

```sh
curl -fsSL https://github.com/Fred-Ko/vscode/releases/latest/download/install.sh | sh
```

[최신 릴리즈 다운로드](https://github.com/Fred-Ko/vscode/releases/latest) · macOS ARM64용 DMG · Fedora x86_64용 RPM

Mac에서는 위 명령을 실행하거나 DMG 안의 **Install or Update VSKode.command**를 두 번 클릭합니다. 설치 도구가 기존 앱 위치와 Dock, `code` 명령을 맞추고 실행 중이던 VSKode를 정상 종료한 뒤 다시 엽니다. [중복 설치와 키체인 안내](docs/fork-releases.md#macos-설치와-업데이트)

### 기본 제공 확장

VSKode를 설치하면 **Extension Hub**, **Open Remote - SSH**, **Sort lines**가 함께 설치되고 창을 연 뒤 자동으로 활성화됩니다. 확장 파일을 별도로 받거나 활성화할 필요가 없습니다. 확장 보기의 `@builtin` 필터에서 각 확장을 확인하고 비활성화할 수 있습니다.

- [Extension Hub](extensions/extension-hub/README.md)에서 GitHub 비공개 저장소, Open VSX와 VSIX를 등록하고 업데이트합니다. SSH 창에서는 연결된 서버의 확장만, 로컬 창에서는 이 컴퓨터의 확장만 관리합니다.
- 명령 팔레트에서 **Remote-SSH: Connect to Host...**로 SSH 서버에 연결합니다. 처음 연결하는 서버에는 해당 VSKode 버전의 원격 서버 파일이 필요할 수 있습니다.
- 편집기에서 정렬할 줄을 선택하고 **Sort lines** 명령을 실행합니다.

## 터미널

### 선택한 터미널만 크게 보기

터미널을 선택하고 <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>Enter</kbd>를 누르면 그 터미널이 **현재 그룹의 공간**을 채웁니다. 같은 키를 다시 누르면 원래 배치로 돌아옵니다.

![Codex와 서버를 나란히 띄운 상태에서 서버 로그만 확대하고 복원하는 예시](docs/terminal-zoom.svg)

그림에서 왼쪽 Codex는 잠시 숨겨져도 계속 실행되고 출력도 쌓입니다. 탭을 옮기거나 패널 높이를 바꿔도 확대 상태가 유지됩니다.

### 터미널별 조절과 입력

- **크기 균등화**　<kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>=</kbd>로 현재 그룹의 분할을 같은 크기로 맞춥니다.
- **개별 글자 크기**　테두리로 표시된 터미널의 글자 크기만 바꿀 수 있습니다.
- **여러 파일 끌어놓기**　모든 경로를 입력합니다. 붙여넣기 보호 모드에서는 줄마다 경로 하나를 넣습니다.
- **한글 입력**　조합 중인 글자의 위치를 바로잡았습니다. macOS 한글 모드에서도 <kbd>Ctrl</kbd> + <kbd>C</kbd>로 실행을 중단할 수 있습니다.

## Codex와 Claude Code

### 대화를 오른쪽 분할에서 이어가기

<kbd>⌘</kbd> <kbd>⌥</kbd> <kbd>⇧</kbd> <kbd>F</kbd>　현재 대화를 오른쪽 새 세션으로 복제

![검색 지연을 분석한 뒤 원본에서는 인덱스를 적용하고 새 세션에서는 캐시를 검토하는 예시](docs/session-fork.svg)

Agent History에서 대화를 열었다면 해당 터미널에 포커스를 두고 바로 단축키를 누르세요. 로컬과 SSH 모두 화면에 세션 ID가 없어도 별도 확인 없이 오른쪽에 분기합니다. Agent History에서 재개한 대화는 훅을 따로 설치할 필요가 없습니다.

터미널에서 CLI를 직접 실행하는 경우에는 다음과 같이 연결합니다.

1. 명령 팔레트에서 **Agent Session: Install Hooks**를 실행합니다. Codex와 Claude Code 중 사용할 항목만 선택합니다.
2. 새 터미널에서 평소처럼 `codex` 또는 `claude`를 실행합니다. Codex가 훅 검토를 요청하면 `/hooks`에서 VSKode 항목을 검토하고 승인합니다.
3. 복제할 대화가 실행 중인 터미널에 포커스를 두고 위 단축키를 누릅니다. 화면에 세션 ID가 보이지 않거나 위로 스크롤한 상태에서도 동작합니다.

**Agent Session: Check Hooks Status**로 등록 상태와 현재 터미널의 연결을 확인합니다. **Agent Session: Uninstall Hooks**로 선택한 프로그램의 VSKode 훅을 제거합니다. SSH 원격 터미널은 연결한 호스트에서 따로 설치합니다.

Agent History 0.5.0과 0.6.0의 터미널별 재개 정보를 지원합니다. Codex의 기본 공유 서버와 사용자 실행 옵션을 유지합니다. [설치 범위와 분기 동작](src/vs/workbench/contrib/terminalContrib/sessionFork/README.md)

## 편집기와 탐색기

기본 설정에서는 Chat과 Copilot 인라인 제안 등 내장 AI 기능을 끄고 보조 사이드바를 숨깁니다. 이전 작업 영역을 복원할 때도 Chat을 자동으로 열지 않습니다. 내장 AI를 사용하려면 `chat.disableAIFeatures`를 `false`로 설정하세요. Chat을 기본으로 표시하려면 **Show View by Default**를 선택하거나 `workbench.secondarySideBar.defaultVisibility`를 `visible`로 설정하세요.

- **편집기 글자 크기**　포커스가 있는 편집기 그룹에만 적용됩니다.
- **새 창에서 열기**　탐색기에서 폴더를 우클릭해 별도 창으로 엽니다.
- **확장 설치**　확장 보기에서 [Open VSX](https://open-vsx.org/)의 확장을 검색하고 설치합니다.

### Git 무시 규칙 추가하기

파일이나 폴더를 우클릭한 뒤 규칙을 저장할 위치를 고릅니다.

- **팀과 공유** → `.gitignore`
- **내 컴퓨터에서만 사용** → `.git/info/exclude`

<details>
<summary><strong>경로 패턴 예시</strong> · packages/api/dist를 선택했다면?</summary>

```text
프로젝트
├── packages/
│   ├── api/dist/     ← 선택한 폴더
│   └── web/dist/
└── tools/dist/
```

- `/packages/api/dist/` — 선택한 폴더만
- `/packages/**/dist/` — api와 web의 dist 폴더
- `**/dist/` — tools까지 포함한 모든 dist 폴더

</details>

---

업스트림 병합을 쉽게 유지하기 위해 공개 확장 API를 우선 사용하고, 필요한 부분만 직접 수정합니다. [MIT 라이선스](LICENSE.txt)
