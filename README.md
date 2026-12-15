# VSKode

[VS Code 공식 업스트림](https://github.com/microsoft/vscode)의 업데이트를 꾸준히 반영하면서 **개인 작업에 필요한 편의 기능만 최소한으로 추가하는 포크**입니다.

[설치](#설치) · [터미널](#터미널) · [AI 도구](#codex와-claude-code) · [편집기·탐색기](#편집기와-탐색기)

## 설치

```sh
curl -fsSL https://github.com/Fred-Ko/vscode/releases/latest/download/install.sh | sh
```

[최신 릴리즈 다운로드](https://github.com/Fred-Ko/vscode/releases/latest) · macOS ARM64용 ZIP · Fedora x86_64용 RPM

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

터미널 상태줄에 **세션 ID**가 보여야 합니다. ID를 찾을 수 없으면 알림이 뜹니다.

### Codex로 코드 수정하기

1. 명령 팔레트에서 **Codex 연결**을 실행합니다.
2. 로컬 Codex의 ChatGPT 계정으로 로그인합니다. GitHub 로그인은 필요 없습니다.
3. 편집기에서 **인라인 채팅**으로 수정을 요청하고 변경 내용을 적용하거나 취소합니다.

지원하는 모델에서는 응답 속도도 선택할 수 있습니다.

## 편집기와 탐색기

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
