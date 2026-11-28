<div align="center">

[English](README.md) | [简体中文](README.zh-CN.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | **한국어** | [العربية](README.ar.md)

<img src="docs/assets/logo.png" alt="Open Ode Agent 로고" width="96" height="96">

# Open Ode Agent

**개인정보 보호를 최우선으로 하는 로컬 우선 오픈소스 데스크톱 AI 코딩 에이전트. 코드를 사내에 두고 싶은 팀을 위해 만들었습니다.**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-desktop-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Privacy-first](https://img.shields.io/badge/Privacy-first-5eead4)](SECURITY.md)
[![Telemetry: none](https://img.shields.io/badge/Telemetry-none-lightgrey)](docs/enterprise.md)

<img src="docs/assets/banner.png" alt="Open Ode Agent: 코드를 내 컴퓨터에만 두는 오픈소스 데스크톱 AI 코딩 에이전트" width="100%">

</div>

Open Ode Agent는 내 컴퓨터 안에서만 동작합니다. **원격 측정(텔레메트리)이나 사용 통계가 없고, 크래시 리포트 전송도, 자동 업데이트도, 백그라운드 네트워크 통신도 없습니다.** 대화, 메모리, 감사 로그, API 키는 모두 로컬에 저장되며, 대화·메모리·감사 기록은 **기본적으로 암호화되어 저장**됩니다. 통신하는 곳은 직접 설정한 모델 엔드포인트와 직접 추가한 MCP 서버, 플러그인 소스뿐입니다. 기업 팀은 **인트라넷 모드**를 켤 수 있습니다. 허용 목록에 없는 목적지로 나가는 연결은 모두 차단되고, **마스킹**이 요청이 컴퓨터를 떠나기 전에 시크릿, 이메일, 전화번호, IP 주소, 내부 도메인, 고객사 이름 같은 사용자 지정 용어를 자리 표시자로 바꿔 줍니다. 마스킹은 암호화가 아닙니다. 가려지지 않은 내용은 클라우드 모델이 그대로 볼 수 있습니다. 데이터가 외부로 전혀 나가지 않게 하려면 로컬 모델이나 사내망 모델을 사용하세요.

## 스크린샷

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-chat-en.png" alt="diff와 승인 단계가 있는 대화"></td>
    <td width="50%"><img src="docs/assets/screenshot-security-en.png" alt="보안 및 개인정보 보호: 인트라넷 모드와 송신 허용 목록"></td>
  </tr>
  <tr>
    <td align="center"><sub>모든 수정은 diff로 보여 주고, 승인해야 반영됩니다.</sub></td>
    <td align="center"><sub>앱에서 인트라넷 모드와 송신 허용 목록을 켠 모습.</sub></td>
  </tr>
</table>

<details>
<summary>마스킹 및 로컬 암호화 설정</summary>

<img src="docs/assets/screenshot-masking-en.png" alt="보안 및 개인정보 보호: 마스킹과 로컬 데이터 암호화" width="720">

</details>

> 스크린샷은 영어 화면입니다. 앱은 영어와 중국어 화면을 지원합니다.

## 주요 기능

- **데스크톱 앱에서 돌아가는 에이전트의 전체 흐름.** 대화, 계획, 서브 에이전트, 컨텍스트 압축은 물론 파일 읽기·수정, 터미널, 각종 도구를 사용할 수 있습니다.
- **통제권은 사용자에게.** 파일을 수정하거나 명령을 실행하기 전에 먼저 물어보고, `allow` / `ask` / `deny` 권한 규칙으로 정책을 통일할 수 있습니다. 명령은 운영체제 샌드박스(macOS Seatbelt, Linux bubblewrap) 안에서 실행할 수 있습니다. 모든 변경은 git diff로 표시되며 되돌릴 수 있습니다.
- **모델은 직접 선택.** 본인의 키(OpenAI, Anthropic, Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax, OpenRouter), 로컬 모델(Ollama, LM Studio, vLLM 등 OpenAI 호환 주소), 사내 게이트웨이를 모두 쓸 수 있습니다. 프리셋은 미리 채워 둔 주소일 뿐이며 수정할 수 있습니다.
- **MCP, 플러그인, 스킬, 훅**으로 사내 도구를 연결하고 팀의 규칙을 적용할 수 있습니다.
- **세션은 로컬에 저장**되며 검색할 수 있습니다. 데스크톱 앱의 API 키는 OS 키체인에 보관되고, 화면에서는 설정하거나 삭제만 할 수 있을 뿐 다시 읽어 볼 수는 없습니다.
- **명령줄 `ode`**로 스크립트에서 사용하거나 현재 적용 중인 정책을 확인할 수 있습니다.

## 인트라넷 모드와 마스킹

개인 설치에서는 인트라넷 모드가 **기본적으로 꺼져 있습니다.** 앱 설정, 환경 변수 `ODE_ENTERPRISE=1`, 또는 관리자가 배포하는 머신 전체 정책 파일(사용자는 덮어쓸 수 없음)로 켜면 다음 보호 기능이 적용됩니다.

| 보호 기능 | 동작 | 기본값 |
| --- | --- | --- |
| 송신 허용 목록 | 에이전트 서버 프로세스의 `fetch`와 소켓 연결(http/https, TLS, WebSocket)을 호스트 이름, `*.` 와일드카드, IP, CIDR, `host:port` 항목과 대조합니다. 리디렉션 단계마다 다시 검사하며, 목록에 없는 곳은 모두 거부합니다. | 인트라넷 모드가 켜져 있으면 켜짐 |
| 마스킹 | 모델에 요청을 보내기 전에 시크릿, 비밀번호, 이메일, 전화번호, IP, 내부 도메인, 사용자 지정 사전의 단어를 `<SECRET_1>` 같은 일관된 자리 표시자로 바꿉니다. 응답과 도구 호출 인수는 화면에 표시하거나 실행하기 전에 원래 값으로 복원됩니다. 대응표는 프로세스 메모리에만 있습니다. | 인트라넷 모드가 켜져 있으면 켜짐 |
| 로컬 데이터 암호화 | 대화 내용, 메모리, 프로필, 감사 기록을 AES-256-GCM으로 암호화합니다. 데스크톱 앱에서는 키를 OS 키체인이 보호합니다. | **기본적으로 켜짐** (인트라넷 모드와 무관) |
| 샌드박스 네트워크 | 명령은 기본적으로 네트워크가 꺼진 상태로 실행됩니다. `git push`처럼 데이터를 밖으로 보내는 명령은 실행 전에 확인을 받습니다. | 인트라넷 모드에서 켜짐 (샌드박스를 쓸 수 있는 환경) |

다음 한계를 꼭 알아 두세요.

- 마스킹은 텍스트를 자리 표시자로 바꾸는 것일 뿐 **암호화가 아닙니다.** 코드 로직이나 파일 구조 같은 나머지 내용은 모델이 그대로 보며, 패턴 매칭은 놓치는 경우도 있습니다. 고객사 이름과 프로젝트 코드명은 사용자 지정 사전에 등록해 두세요.
- 허용 목록은 에이전트 자신의 프로세스에만 적용됩니다. 하위 프로세스(Bash, stdio 방식 MCP 서버, git)는 샌드박스와 승인 절차로 통제됩니다. 샌드박스를 쓸 수 없는 환경에서는 호스트 방화벽이나 송신 프록시를 함께 사용하세요.
- OS 키체인이 없는 환경(예: 서버에서 쓰는 CLI)에서는 데이터 키가 데이터 폴더의 `0600` 권한 파일로 저장됩니다. 복사본이나 백업은 보호하지만, 같은 사용자로 실행되는 다른 프로그램은 막지 못합니다. 키 관리 시스템이 있다면 `ODE_DATA_KEY`로 키를 주입할 수 있습니다.
- 데이터를 **전혀** 밖으로 내보내지 않는 방법은 로컬 모델이나 사내망 모델을 쓰는 것뿐입니다.

자세한 설명, 정책 파일 예시, 전체 기본값은 [docs/enterprise.md](docs/enterprise.md)를 참고하세요.

## 빠른 시작

아직 배포용 설치 파일은 없으며, 소스에서 빌드합니다. Node.js 24 이상과 pnpm 10이 필요합니다.

```bash
git clone https://github.com/mc7yxyyq96-sketch/open-ode-agent.git
cd open-ode-agent
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 선택: 검사 실행
pnpm desktop                               # 데스크톱 앱 빌드 후 실행
pnpm ode help                              # 명령줄
```

실행한 뒤 '연결'을 열어 모델을 추가하세요. 키를 붙여 넣거나 로컬 또는 사내망 주소를 지정하면 됩니다. 설치 파일을 직접 만들려면 해당 OS에서 `pnpm dist:linux`, `pnpm dist:win`, `pnpm dist:mac`을 실행하세요. 지금까지는 주로 Linux에서 개발하고 테스트했으며, macOS와 Windows 빌드는 검증이 상대적으로 적습니다.

**대상 컴퓨터가 인터넷에 연결되지 않나요?** [docs/offline-install.md](docs/offline-install.md)를 참고하세요. 사내 npm 미러나 미리 채워 둔 pnpm 스토어로 소스에서 설치할 수 있습니다.

## 확장 지점

Open Ode Agent는 각자의 환경에 맞게 고쳐 쓰도록 만들었습니다.

| 확장 지점 | 위치 | 용도 |
| --- | --- | --- |
| 모델 제공자 | `packages/core/src/provider` | 벤더 프리셋이나 자체 프로토콜을 추가합니다. OpenAI Chat / Responses 또는 Anthropic Messages와 호환되는 주소는 코드 없이 '연결'에서 바로 추가할 수도 있습니다. |
| MCP | `~/.ode/settings.json` 또는 프로젝트의 `.ode/settings.json` 안 `mcpServers` | stdio나 HTTP로 사내 도구와 지식 베이스를 연결합니다. 예제 서버는 `examples/mcp-inventory`에 있습니다. |
| 플러그인 | `~/.ode/plugins/`, `packages/core/src/plugins` | 스킬, 명령, 훅, MCP 설정을 한데 묶어 배포합니다. git 소스는 특정 커밋에 고정되고 내용 다이제스트로 검증됩니다. |
| 스킬과 훅 | `~/.ode/skills/`, 설정의 `hooks` | 팀 규칙과 운영 문서, 도구 호출 전후에 실행되는 감사·차단 스크립트. |
| 기업 정책 | `packages/core/src/enterprise` | 허용 목록, 마스킹, 암호화 구현입니다. `KeyWrapper`를 교체하면 사내 KMS와 연동할 수 있습니다. |

저장소 구성: `packages/core`(에이전트 코어), `packages/server`(127.0.0.1에서만 수신하고 무작위 토큰을 쓰는 로컬 HTTP 서버), `packages/client`(TypeScript 클라이언트), `apps/desktop`(Electron 앱), `apps/cli`(`ode` 명령).

## 문서

- [docs/enterprise.md](docs/enterprise.md): 인트라넷 모드, 마스킹, 암호화 저장소, 확장 지점 (중국어·영어)
- [docs/offline-install.md](docs/offline-install.md): 인터넷 없이 소스에서 설치
- [SECURITY.md](SECURITY.md): 보안 모델, 알려진 한계, 취약점 신고 방법

## 프로젝트의 유래

Open Ode Agent는 **Hi Agent 0.3.8**을 바탕으로 기능을 덜어 낸 오픈소스 버전입니다. 코딩 에이전트의 핵심(대화와 에이전트 기본 흐름, 파일 수정, 터미널과 도구, 권한과 샌드박스, 본인 키와 로컬 모델, MCP, 세션과 git diff)만 남기고 나머지는 뺐습니다. 위에서 소개한 보안 기능은 이 버전에서 새로 추가했습니다.

## 라이선스

[MIT](LICENSE) © Open Ode Agent contributors
