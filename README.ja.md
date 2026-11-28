<div align="center">

[English](README.md) | [简体中文](README.zh-CN.md) | [Русский](README.ru.md) | **日本語** | [한국어](README.ko.md) | [العربية](README.ar.md)

<img src="docs/assets/logo.png" alt="Open Ode Agent のロゴ" width="96" height="96">

# Open Ode Agent

**プライバシーを最優先にした、ローカルファーストのオープンソース デスクトップ AI コーディングエージェント。コードを社内に留めたいチームのために。**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-desktop-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Privacy-first](https://img.shields.io/badge/Privacy-first-5eead4)](SECURITY.md)
[![Telemetry: none](https://img.shields.io/badge/Telemetry-none-lightgrey)](docs/enterprise.md)

<img src="docs/assets/banner.png" alt="Open Ode Agent: コードを自分のコンピューターに留めるオープンソースのデスクトップ AI コーディングエージェント" width="100%">

</div>

Open Ode Agent は、あなたのコンピューターの上だけで動きます。**テレメトリーや利用統計はなく、クラッシュレポートの送信も、自動アップデートも、バックグラウンドでの通信もありません。** チャット、メモリ、監査ログ、API キーはすべてローカルに保存され、チャット・メモリ・監査記録は**デフォルトで暗号化して保存**されます。通信先は、あなたが設定したモデルのエンドポイントと、自分で追加した MCP サーバーおよびプラグインの取得元だけです。企業のチームは**イントラネットモード**を有効にできます。送信先の許可リストに載っていない宛先はすべて遮断され、**マスキング**によって、リクエストがマシンを出る前に、シークレット、メールアドレス、電話番号、IP アドレス、社内ドメイン、顧客名などの独自用語がプレースホルダーに置き換えられます。マスキングは暗号化ではありません。マスクされなかった内容は、クラウドのモデルからそのまま見えます。データを一切外に出さない運用にするには、ローカルモデルか社内ネットワーク内のモデルを使ってください。

## スクリーンショット

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-chat-en.png" alt="diff と承認ステップのあるチャット"></td>
    <td width="50%"><img src="docs/assets/screenshot-security-en.png" alt="セキュリティとプライバシー: イントラネットモードと送信許可リスト"></td>
  </tr>
  <tr>
    <td align="center"><sub>編集はすべて diff で表示され、承認するまで反映されません。</sub></td>
    <td align="center"><sub>アプリ内でイントラネットモードと送信許可リストを有効にした状態。</sub></td>
  </tr>
</table>

<details>
<summary>マスキングとローカル暗号化の設定</summary>

<img src="docs/assets/screenshot-masking-en.png" alt="セキュリティとプライバシー: マスキングとローカルデータの暗号化" width="720">

</details>

> スクリーンショットは英語表示です。アプリは英語と中国語の表示に対応しています。

## 主な特長

- **デスクトップアプリで動くエージェントの一連の流れ。** 対話、プラン、サブエージェント、コンテキストの圧縮に加え、ファイルの読み書き、ターミナル、各種ツールを使えます。
- **主導権はあなたに。** ファイルの編集やコマンドの実行の前には確認を求め、`allow` / `ask` / `deny` の権限ルールで方針をそろえられます。コマンドは OS のサンドボックス（macOS は Seatbelt、Linux は bubblewrap）内で実行できます。変更はすべて git diff として表示され、元に戻せます。
- **モデルは持ち込み。** 自分のキー（OpenAI、Anthropic、Gemini、DeepSeek、Qwen、Kimi、GLM、MiniMax、OpenRouter）、ローカルモデル（Ollama、LM Studio、vLLM など OpenAI 互換のアドレス）、社内のゲートウェイのいずれも使えます。プリセットはあらかじめ入力されたアドレスにすぎず、変更できます。
- **MCP、プラグイン、スキル、フック**で、社内ツールの接続やチームの規約の徹底ができます。
- **セッションはローカルに保存**され、検索できます。デスクトップ版の API キーは OS のキーチェーンに保管され、画面からは設定と削除だけができ、読み戻すことはできません。
- **コマンドラインの `ode`** で、スクリプトからの利用や、現在有効なポリシーの確認ができます。

## イントラネットモードとマスキング

個人でインストールした場合、イントラネットモードは**デフォルトでオフ**です。アプリの設定、環境変数 `ODE_ENTERPRISE=1`、または管理者が配布するマシン全体のポリシーファイル（ユーザーは上書きできません）でオンにすると、次の保護が有効になります。

| 保護 | 内容 | デフォルト |
| --- | --- | --- |
| 送信許可リスト | エージェントのサーバープロセスの `fetch` とソケット接続（http/https、TLS、WebSocket）を、ホスト名、`*.` ワイルドカード、IP、CIDR、`host:port` の項目と照合します。リダイレクトのたびに再チェックし、それ以外は拒否します。 | イントラネットモードがオンのときオン |
| マスキング | モデルへリクエストを送る前に、シークレット、パスワード、メールアドレス、電話番号、IP、社内ドメイン、カスタム辞書の語を `<SECRET_1>` のような安定したプレースホルダーに置き換えます。回答とツール呼び出しの引数は、表示や実行の前に元の値へ戻されます。対応表はプロセスのメモリ内にしか置かれません。 | イントラネットモードがオンのときオン |
| ローカルデータの暗号化 | チャットの内容、メモリ、プロフィール、監査記録を AES-256-GCM で暗号化します。デスクトップ版では、鍵を OS のキーチェーンで保護します。 | **デフォルトでオン**（イントラネットモードとは無関係） |
| サンドボックスのネットワーク | コマンドは既定でネットワークなしで実行されます。`git push` など外部へデータを送るコマンドは、実行前に確認を求めます。 | イントラネットモードでオン（サンドボックスが使える環境） |

次の制限を必ず理解したうえでお使いください。

- マスキングはテキストをプレースホルダーに置き換えるだけで、**暗号化ではありません**。コードのロジックやファイル構成など、それ以外の内容はモデルから見え、パターンマッチによる検出には漏れもあり得ます。顧客名やプロジェクトのコードネームはカスタム辞書に登録してください。
- 許可リストが対象とするのはエージェント自身のプロセスです。子プロセス（Bash、stdio 型の MCP サーバー、git）は、サンドボックスと承認で制御されます。サンドボックスが使えない環境では、ホストのファイアウォールや送信プロキシを併用してください。
- OS のキーチェーンがない環境（たとえばサーバー上の CLI）では、データ鍵はデータフォルダー内の `0600` のファイルになります。コピーやバックアップは守れますが、同じユーザーで動く別のプログラムからは守れません。鍵管理システムがある場合は `ODE_DATA_KEY` で鍵を渡せます。
- データを**まったく**外に出さないようにできるのは、ローカルモデルか社内ネットワーク内のモデルを使う場合だけです。

詳細、ポリシーファイルの例、デフォルト値の一覧は [docs/enterprise.md](docs/enterprise.md) を参照してください。

## クイックスタート

現時点では配布用インストーラーはなく、ソースからビルドします。Node.js 24 以上と pnpm 10 が必要です。

```bash
git clone https://github.com/mc7yxyyq96-sketch/open-ode-agent.git
cd open-ode-agent
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 任意: チェックを実行
pnpm desktop                               # デスクトップアプリをビルドして起動
pnpm ode help                              # コマンドライン
```

起動したら「接続」を開いてモデルを追加します。キーを貼り付けるか、ローカルや社内ネットワークのアドレスを指定してください。インストーラーを自分で作る場合は、対応する OS で `pnpm dist:linux`、`pnpm dist:win`、`pnpm dist:mac` を実行します。これまでの開発とテストは主に Linux で行っており、macOS と Windows のビルドは検証が十分ではありません。

**対象のマシンがインターネットに接続できない場合は**、[docs/offline-install.md](docs/offline-install.md) を参照してください。社内の npm ミラーや、事前に用意した pnpm ストアを使ってソースからインストールできます。

## 拡張ポイント

Open Ode Agent は、自分たちの環境に合わせて作り変えられることを前提に作られています。

| 拡張ポイント | 場所 | 用途 |
| --- | --- | --- |
| モデルプロバイダー | `packages/core/src/provider` | ベンダーのプリセットや独自プロトコルを追加します。OpenAI Chat / Responses または Anthropic Messages 互換のアドレスなら、コードを書かずに「接続」から追加することもできます。 |
| MCP | `~/.ode/settings.json` またはプロジェクトの `.ode/settings.json` の `mcpServers` | stdio または HTTP で社内ツールやナレッジベースに接続します。サンプルサーバーは `examples/mcp-inventory` にあります。 |
| プラグイン | `~/.ode/plugins/`、`packages/core/src/plugins` | スキル、コマンド、フック、MCP 設定をまとめて配布できます。git のソースは特定のコミットに固定され、内容のダイジェストで検証されます。 |
| スキルとフック | `~/.ode/skills/`、設定内の `hooks` | チームの規約や手順書、ツール呼び出しの前後で動く監査・ブロック用スクリプト。 |
| 企業向けポリシー | `packages/core/src/enterprise` | 許可リスト、マスキング、暗号化の実装です。`KeyWrapper` を差し替えると社内の KMS に接続できます。 |

リポジトリ構成: `packages/core`（エージェントのコア）、`packages/server`（127.0.0.1 のみで待ち受け、ランダムなトークンを使うローカル HTTP サーバー）、`packages/client`（TypeScript クライアント）、`apps/desktop`（Electron アプリ）、`apps/cli`（`ode` コマンド）。

## ドキュメント

- [docs/enterprise.md](docs/enterprise.md): イントラネットモード、マスキング、暗号化ストレージ、拡張ポイント（中国語・英語）
- [docs/offline-install.md](docs/offline-install.md): インターネットなしでソースからインストール
- [SECURITY.md](SECURITY.md): セキュリティモデル、既知の制限、脆弱性の報告方法

## このプロジェクトの由来

Open Ode Agent は、**Hi Agent 0.3.8** をもとに機能を絞り込んだオープンソース版です。コーディングエージェントの中核（対話とエージェントの基本の流れ、ファイル編集、ターミナルとツール、権限とサンドボックス、自分のキーとローカルモデル、MCP、セッションと git diff）を残し、それ以外は取り除きました。上で紹介したセキュリティ機能は、このバージョンで新たに加えたものです。

## ライセンス

[MIT](LICENSE) © Open Ode Agent contributors
