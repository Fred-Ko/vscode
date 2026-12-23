# Git Desktop

Git Desktop은 VSKode 데스크톱 앱과 원격 서버에 포함됩니다. 왼쪽 활동 표시줄의 **Git Desktop**을 누르거나 명령 팔레트에서 **Git Desktop: Open Git Desktop**을 실행하세요. 기존 소스 제어 화면도 계속 쓸 수 있습니다.

## 저장소 전환

1. **Current repository**에서 현재 작업 영역이나 최근 저장소를 선택합니다. 폴더를 직접 열거나 저장소를 초기화하고 복제할 수도 있습니다.
2. 실제 저장소 루트 경로를 확인하고 **Open in New Window** 또는 **Open in Current Window**를 선택합니다.
3. 선택한 방식을 계속 쓰려면 **Remember my choice**를 체크합니다. 취소하거나 현재 저장소를 선택하면 창과 기본값이 유지됩니다.

**Git Desktop: Default Repository Window...**에서 기본값을 바꿀 수 있습니다. **Ask Every Time**을 고르면 다시 묻습니다. 사용자 설정 `gitDesktop.repositoryWindow`에 저장되는 값은 각각 `newWindow`, `currentWindow`, `ask`입니다. 기본값은 `ask`입니다.

SSH 창에서는 연결된 서버의 Git과 파일을 사용합니다. 창을 바꿔도 원격 연결 대상이 유지됩니다. Git Desktop에서 최근에 연 경로는 이 기기의 프로필에 로컬과 원격 연결별로 최대 30개씩 저장합니다.

## 변경 검토와 커밋

- **Changes**의 체크박스는 Git 인덱스와 연결됩니다. 체크하면 스테이징되고 해제하면 스테이징이 취소됩니다. 터미널과 소스 제어에도 같은 상태가 보입니다. 여러 파일은 Shift와 Cmd 또는 Ctrl로 선택합니다.
- 대시가 표시된 파일은 일부만 스테이징된 상태입니다. **Included**와 **Remaining**으로 양쪽을 확인합니다. 일반 텍스트 수정은 비교 화면에서 커서를 옮긴 뒤 **Stage Change** 또는 **Unstage Change**로 Git 변경 구간 단위로 처리할 수 있습니다.
- **Summary**를 입력하고 **Commit**을 누르거나 macOS에서 Cmd+Enter, Linux에서 Ctrl+Enter를 누릅니다. 커밋 버튼의 화살표에서 푸시, 마지막 커밋 수정·취소, 최근 메시지 재사용을 선택합니다.
- **Discard Changes...**는 확인 후 스테이징되지 않은 변경에만 적용됩니다. 저장하지 않은 편집이 있거나 확인 중 파일이 바뀌면 중단합니다.
- 비교를 지원하지 않는 큰 파일과 바이너리는 **Open File**로 엽니다. 충돌 파일은 기존 병합 편집기에서 해결합니다.

## 우클릭 무시 규칙

| 메뉴 | 동작 |
| --- | --- |
| **Ignore File** | 저장소 루트의 `.gitignore`에 추가합니다. 팀에 공유하려면 이 파일을 커밋합니다. |
| **Ignore File Locally** | Git이 알려 준 `info/exclude`에 추가합니다. 커밋에 포함되지 않습니다. 같은 저장소의 연결된 워크트리에는 함께 적용됩니다. |
| **Ignore Folder** · **Ignore Folder Locally** | 선택한 파일의 상위 폴더를 가까운 순서로 보여 줍니다. |
| **Ignore All … Files** | 선택한 확장자 패턴을 `.gitignore`에 추가합니다. 최대 다섯 가지 확장자를 표시합니다. |
| **Manage Ignore Rules...** | 공유 규칙과 로컬 규칙 중 편집할 파일을 선택합니다. |

여러 파일을 선택한 상태에서 선택 범위 밖의 파일을 우클릭하면 그 파일에만 적용합니다. `.gitignore` 자체는 대상에서 제외합니다. 이미 추적 중인 파일은 규칙을 추가해도 계속 추적됩니다. 알림의 **Undo**는 이후 편집이 없을 때 해당 규칙 추가를 취소합니다.

## 브랜치와 기록

- **Current branch**에서 전환하거나 새 브랜치를 만들고 다른 브랜치와 비교합니다. 미커밋 변경을 유지하거나 임시 보관한 뒤 전환할 수 있습니다.
- 상단 동기화 버튼은 브랜치 상태에 따라 가져오기, 풀, 푸시 또는 게시를 제안합니다. **Create Pull Request**는 필요한 경우 확인 후 브랜치를 푸시하고 GitHub의 작성 페이지를 엽니다. 최종 제출은 GitHub에서 합니다.
- **Stashes**에서 임시 보관, 내용 확인, 적용, 꺼내기, 삭제를 실행합니다.
- **History** 또는 **Git Graph**에서 커밋을 선택하면 파일별 차이가 표시됩니다. 그래프에서는 전체 브랜치, 현재 브랜치, 내 커밋으로 필터링할 수 있습니다. `gitDesktop.showGraphOnOpen`을 끄면 처음 열 때 그래프가 자동으로 열리지 않습니다. **Git Desktop: Show Git Graph**로 다시 열 수 있습니다.

### 특정 커밋으로 리셋

**History** 또는 **Git Graph**에서 커밋을 우클릭하고 빨간색 **Reset to This Commit...**을 선택합니다. 리셋 방식과 대상 브랜치, 전후 커밋, 빠지는 커밋 수를 확인한 뒤 실행합니다. 확인창에서 취소하면 저장소가 바뀌지 않습니다.

| 방식 | 작업 파일 | 스테이징 영역 |
| --- | --- | --- |
| **Soft** | 유지 | 기존 인덱스 유지 |
| **Mixed** | 유지 | 선택한 커밋으로 재설정 |
| **Hard** | 추적 중인 변경 삭제 | 선택한 커밋으로 재설정 |

**Hard**는 저장하지 않은 편집이 있거나 추적되지 않은 파일과 무시된 파일을 덮어쓸 수 있으면 중단합니다. 리셋은 현재 로컬 브랜치에만 적용합니다. 공유된 기록을 유지하면서 특정 커밋의 변경을 취소하려면 **Revert Commit...**을 사용하세요.

## 구현과 검증

`extensions/git-desktop`은 신뢰하는 작업 영역의 Git 실행과 내장 `vscode.git` API 호출을 담당합니다. 내장 Git 또는 Git Desktop을 비활성화하면 전용 뷰가 숨겨집니다. 임의의 가상 파일 시스템에서는 실행되지 않습니다.

사이드바, 읽기 전용 Monaco 비교 편집기와 그래프 패널은 `src/vs/workbench/contrib/gitDesktop`에 있습니다. 공개 확장 API로 임의의 편집기 영역과 패널에 네이티브 컨트롤을 함께 배치하기 어려워 데스크톱 진입점에 등록 모듈 하나를 추가했습니다. 두 구성 요소는 `common/gitDesktopProtocol.d.ts`의 요청과 응답만 교환합니다. 일반 VS Code에 VSIX만 설치해서 쓰는 구성은 지원하지 않습니다.

저장소 루트에서 다음 명령으로 검증합니다.

```sh
pnpm --dir extensions/git-desktop run test
pnpm run build-fast
./scripts/test.sh --run src/vs/workbench/contrib/gitDesktop/test/browser/gitDesktop.test.ts
```

Git 테스트는 임시 저장소와 로컬 원격 저장소를 만듭니다. 배포 작업은 데스크톱과 원격 서버 양쪽에서 확장 식별자, 의존성, 기본값과 실행 파일을 확인합니다.
