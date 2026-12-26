# sbx 内の ACP エージェントをホストの Claude Code から操作する PoC

## 目的

Docker Sandboxes（`sbx`）の中で Claude Code を ACP（Agent Client Protocol）エージェントとして動かし、ホスト側の Claude Code（メインエージェント）から MCP ツールで操作できるかを確かめる。
まず検証（PoC）を行い、結果を記録する。いけそうなら、そのあとで設計をまとめる。本実装はまだしない。

## 背景

- 似たことを、別の方式で実装したものがある。実装の進め方、ファイルの構成、文書の書き方はこれに合わせる
    - [ngyuki/sbx-claude-relay](https://github.com/ngyuki/sbx-claude-relay)
    - ホストの stdio MCP サーバーが Agent SDK で、`sbx exec -i` の先のサンドボックス内の claude を stream-json で動かす方式
    - 最初に `AGENTS.md`、`notes/requirements.md`、`notes/design.md` を読む。特に「不変条件」「採用しなかった案」「セキュリティ」を参考にする
- 今回は、それとは違う「ACP を使う方式」を試す

## わかっていること（未確認のものを含む）

- `claude-agent-acp`（npm の `@agentclientprotocol/claude-agent-acp`）は、Agent SDK で Claude Code を ACP エージェントにするアダプター
- Docker がサンドボックスにこれを入れる kit を出している（`sbx/claude-acp`、`docker/sbx-kit-claude-acp`）。Codex 版（`sbx/codex-acp`）もある
- Docker のブログでは、`sbx exec -i <sandbox> claude-agent-acp` を Zed のカスタムエージェントとして使っている。ACP は stdin/stdout の JSON-RPC
- ホストの Claude Code は ACP のクライアントではない。間に「ACP クライアントになる stdio の MCP サーバー」を置く必要がある
- ACP はクライアントから話しかける方式で、エージェントが自分からホストにメッセージを送ることはできない
- 想定する構成：

```text
Host
  Claude Code (Main Agent)
      | MCP (stdio)
      v
  MCP server (ACP client, Node + TypeScript)
      | sbx exec -i <sandbox> claude-agent-acp
      | (ACP / JSON-RPC over stdin / stdout)
      v
  Docker Sandbox (sbx)
    claude-agent-acp -> Claude Code
```

kit の名前と使い方、アダプターのバージョン、ACP のバージョンは変わっているかもしれない。最初に公式の情報（Docker のドキュメントと Docker Hub、claude-agent-acp のリポジトリ）で確かめる。

## 検証したいこと

1. kit を入れたサンドボックスで、`sbx exec -i` から `claude-agent-acp` を起動し、`initialize` → `session/new` → `session/prompt` でターンが完了すること
2. 同じセッションに続けてプロンプトを送り、会話の文脈が保たれること
3. `session/update` の通知で、途中経過（テキスト、ツールの実行）を受け取れること
4. `session/cancel` で実行中のターンを止められること
5. `session/request_permission` がホストに届き、許可と拒否を返せること
6. プロセスを止めて起動し直し、`session/load`（対応していれば）で会話を再開できること
7. stdin を閉じたとき、またホスト側のプロセスが強制終了したとき、サンドボックス内にプロセスが残るか
8. 1 ターンにかかる時間（sbx-claude-relay の検証結果と比べる）

ホスト側の ACP クライアントは、まず小さなスクリプトで試す。公式の ACP の SDK（TypeScript）があれば使ってよい。

## セキュリティ上の制約（必ず守る）

- ホスト側の ACP クライアントは、`fs/*`（ファイルの読み書き）と `terminal/*`（コマンドの実行）の capability を提供しない
    - 提供すると、サンドボックスからホストのファイルやコマンドに触れられるようになる
    - `initialize` で何を宣言したかを記録し、エージェントから呼ばれた場合はエラーを返すことも確かめる
- sbx 内からホスト上の任意のコマンドを実行できる仕組みを提供しない
- ホスト側の認証情報、環境変数、セッション履歴をサンドボックスに渡さない
- ポートの公開、ソケットのマウント、sbx のネットワーク制限の緩和はしない
- エージェントの出力は信頼できないデータとして扱い、ホストのシェルコマンドとして実行しない
- 認証情報やトークンをログに出力しない

## 進め方

- サンドボックスは、カレントディレクトリの `sbxenv.yaml` で定義する
    - `sbx env create .` のように PATH を明示して作る（`~/.sbxenv.yaml` には依存しない。その内容には触れない）
    - ホストで実行するコードをサンドボックスから書き換えられないよう、ワークスペースは `workspace/` サブディレクトリだけをマウントする
    - サンドボックスの作成・削除・作り直しはユーザーが行う。必要になったら頼む
- 文書は `notes/` に置く（`requirements.md`、`plan.md`、`verification.md`）。検証スクリプトは `experiments/` に置く
- 検証の計画を立てたら、実行する前にユーザーの承認を得る
- API の利用料がかかる検証（エージェントにプロンプトを送るもの）は、実行前にユーザーの了承を得る
- 検証のあとは、ホストとサンドボックスの両方でプロセスが残っていないことを確かめる

## まとめてほしいこと

- `notes/verification.md` に、検証項目ごとの結果（可・不可、実測値、根拠）
- sbx-claude-relay（stream-json + Agent SDK）と比べた長所と短所
    - 割り込み、許可の問い合わせ、再開、プロセスの片付け、速さ、ほかのエージェント（Codex）への対応、プロトコルの安定性
- 本実装に進むなら、その方針の案（sbx-claude-relay の `notes/design.md` の章立てに合わせる）

## 書き方

- ユーザーへの返答、文書、コミットメッセージ、コードコメントは日本語。usage、ログ、エラーメッセージは英語
- コミットメッセージは Conventional Commits の形式
- `.ts` のインデントは 4 スペース

## 検証の手順（承認済み）

上の依頼をもとに立てた手順です。

- kit は `docker.io/sbx/claude-acp`（mixin）を `sbxenv.yaml` の `kits` に入れる。タグは `0.119.2` に固定する
- ホスト側の ACP クライアントは公式 SDK（`@agentclientprotocol/sdk`）で書き、ACP v1 で検証する
- 費用のかかる検証はモデルを `sonnet`（`configOptions` のエイリアス。ID の `claude-sonnet-5-5` は指定できなかった）に固定する（sbx-claude-relay の 6 章と比べるため）
- sbx の claude は既定で `bypassPermissions` なので、許可の問い合わせの検証ではセッションのモードを切り替える

| #   | スクリプト          | 内容                                                                           | API 費用 |
|-----|---------------------|--------------------------------------------------------------------------------|----------|
| 0   | `probe.ts`          | `initialize` と `session/new` の応答、起動時間                                 | なし     |
| 0b  | `fs-deny.ts`        | 偽エージェントから `fs/*` と `terminal/*` を呼び、エラーが返るか               | なし     |
| 1-3 | `turns.ts`          | 識別子の 4 ターンとツールを使う 1 ターン。文脈と `session/update` の種類       | あり     |
| 4   | `cancel.ts`         | `sleep 60` の実行中に `session/cancel`                                         | あり     |
| 5   | `permission.ts`     | Write の許可の問い合わせに、拒否と許可を返す                                   | あり     |
| 6   | `load.ts`           | 起動し直して `session/load` と `session/resume` で再開                         | あり     |
| 7   | `cleanup.ts`        | stdin を閉じる、ホスト側を SIGKILL する、バックグラウンドタスクがある、の各場合 | あり     |
| 8   | `bench.ts`          | 短い質問 5 ターンの時間                                                        | あり     |
| 9   | `mcp-poc/server.ts` | 最小の MCP サーバーを作り、ホストの Claude Code から呼べるか                   | あり     |
