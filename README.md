# Code - OSS 포크

터미널에서 여러 작업을 나란히 실행하는 개발 흐름을 개선한 VS Code 포크입니다. 공식 업스트림 업데이트를 계속 반영할 수 있도록 기존 구조를 유지하면서 필요한 기능을 조금씩 추가합니다.

## 추가·수정한 기능

| 기능 | 내용 |
| --- | --- |
| 터미널 개별 확대·복원 | 선택한 분할을 그룹 영역 전체로 확대하고, 원래 순서와 크기 비율로 복원합니다. 실행 중인 프로세스는 유지합니다. macOS: `⌘⇧Enter` |
| 터미널 분할 크기 균등화 | 현재 그룹의 분할을 같은 크기로 맞춥니다. macOS: `⌘⇧=` |
| 터미널 포커스 표시 | 입력 중인 터미널에 테두리를 표시해 다른 분할과 구분합니다. |
| 한글 입력 위치 수정 | 터미널의 한글 조합 입력과 커서 위치를 어긋나게 하던 중복 여백을 제거했습니다. |
| 확장 검색·설치 | Open VSX를 연결해 Code - OSS에서 확장을 검색하고 설치할 수 있습니다. |
| macOS 아이콘 | Dock과 앱에 표시되는 아이콘을 파란색 아이콘으로 교체했습니다. |
| 자동 릴리즈·설치 | `main`에 변경이 반영되면 Mac ARM64 ZIP과 Fedora x86_64 RPM을 생성하고, 설치 스크립트를 함께 배포합니다. |

## 설치

[최신 릴리즈 다운로드](https://github.com/Fred-Ko/vscode/releases/latest) 또는 아래 명령을 사용합니다.

```sh
curl -fsSL https://github.com/Fred-Ko/vscode/releases/latest/download/install.sh | sh
```

지원 환경은 **macOS ARM64**와 **Fedora x86_64**입니다. Mac 앱은 `~/Applications`에 설치하며, Apple Developer Program 가입 없이 무료 로컬 서명을 사용합니다.

터미널 분할·포커스 이동·높이 조절·닫기 등에 지정한 개인 단축키는 사용자 프로필 설정이며, 배포 앱에 포함되지 않습니다.

---

원본: [microsoft/vscode](https://github.com/microsoft/vscode) · 라이선스: [MIT](LICENSE.txt)
