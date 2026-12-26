# sbx-acp-relay

[English](README.md)

[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/)（`sbx`）の中の Claude Code または Codex を、ホストのエージェントから、会話の文脈を保つサブエージェントとして使うための MCP サーバーです。サブエージェントとは [ACP（Agent Client Protocol）](https://agentclientprotocol.com/)で話します。

```text
Host
  Claude Code / Codex
      | MCP (stdio)
      v
  sbx-acp-relay
      | sbx exec -i (stdin / stdout)
      v
  Docker Sandbox
    ACP adapter -> Claude Code / Codex
```

- 通信は `sbx exec` の stdin と stdout だけで行います。ポートの公開やソケットのマウントはしません

## 必要なもの

- `sbx`
- Node.js 22.18 以上
- ACP アダプターの kit が入り、エージェントにログインできるサンドボックス

サンドボックスは、プロジェクトの `sbxenv.yaml` で kit を指定して作ります。

```yaml
schemaVersion: "1"
agent: claude                                # Codex なら codex
kits:
  - docker.io/sbx/claude-acp:0.119.2         # Codex なら docker.io/sbx/codex-acp:2.18.0
```

```sh
sbx env create
```

## インストール

```sh
npm ci
npm run bundle
```

`dist/sbx-acp-relay.js` ができます。依存も含めた 1 ファイルなので、好きな場所に置けます。

### Claude Code

プロジェクトの `.mcp.json` に登録します。

```json
{
  "mcpServers": {
    "sbx-acp-relay": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/sbx-acp-relay.js", "--agent=claude"]
    }
  }
}
```

### Codex

`~/.codex/config.toml` か、プロジェクトの `.codex/config.toml` に登録します。プロジェクトの設定は、Codex でそのプロジェクトを信頼しているときだけ読み込まれます。

```toml
[mcp_servers.sbx-acp-relay]
command = "node"
args = ["/path/to/sbx-acp-relay.js", "--agent=codex"]
env_vars = ["TMUX", "TMUX_PANE", "XDG_RUNTIME_DIR"]
```

- `env_vars` は、tmux のペインに動きを表示するときに要ります
- Codex は MCP ツールの呼び出しに承認を求めます。承認を求める相手がいない `codex exec` では失敗します
- 承認を省く場合は `default_tools_approval_mode = "approve"` を加えます。サブエージェントがワークスペースのファイルを変える作業も、確認なしで始まるようになります

### スキル

メインエージェントに使い方を教えるスキルです。

```sh
npm run skill:copy                          # Claude Code（~/.claude/skills）
npm run skill:copy -- ~/.agents/skills      # Codex
```

スキルを更新したら、もう一度実行すると上書きされます。スキルを編集しながら試すときは、`skill:copy` の代わりに `skill:link` を使うと、コピーではなくシンボリックリンクを張ります。

## ツール

| ツール   | 役割                                                                              |
|----------|-----------------------------------------------------------------------------------|
| `start`  | サブエージェントを起動する。`resume_last` か `resume_session_id` で会話を再開する |
| `send`   | メッセージを送り、`wait_seconds` 秒まで結果を待つ                                 |
| `wait`   | ターンの完了を待つ                                                                |
| `cancel` | 実行中のターンを中断する。会話は続けられる                                        |
| `status` | 状態を表示する                                                                    |
| `stop`   | サブエージェントを止める                                                          |
| `watch`  | 動きを表示する tmux のペインを開く                                                |

- `name` を分けると、複数のサブエージェントを並行して使えます
- tmux の中で使うと、`start` のときに `watch` のペインも開きます。開きたくないときは、`SBX_ACP_RELAY_WATCH_TMUX_ARGS` を空文字にします

## 設定

コマンドライン引数か環境変数で指定します。両方あれば、コマンドライン引数を優先します。

| 引数                 | 環境変数                         | 内容                                                                                                                   |
|----------------------|----------------------------------|------------------------------------------------------------------------------------------------------------------------|
| `--agent`            | `SBX_ACP_RELAY_AGENT`            | サンドボックスで動かすエージェント。`claude` か `codex`。必須                                                          |
| `--sandbox`          | `SBX_ACP_RELAY_SANDBOX`          | サンドボックス名。既定では `sbxenv.yaml` から決める                                                                    |
| `--model`            | `SBX_ACP_RELAY_MODEL`            | 新しい会話で使うモデル。既定はエージェントの既定のモデル。`start` の `model` が優先される                              |
| `--max-wait-seconds` | `SBX_ACP_RELAY_MAX_WAIT_SECONDS` | `send` と `wait` で待つ時間の上限（秒）。既定は 240                                                                    |
| `--watch-tmux-args`  | `SBX_ACP_RELAY_WATCH_TMUX_ARGS`  | `watch` のペインを開く `tmux split-window` のオプション。既定は `-d -v -l 30% -b`。空文字なら `start` のときに開かない |

引数は `--agent=claude` と `--agent claude` のどちらの書き方もできます。ただし `--watch-tmux-args` は、値が `-` で始まるので `=` でつなげて書きます。

```json
"args": ["/path/to/sbx-acp-relay.js", "--agent=claude", "--watch-tmux-args=-d -h -l 40%"]
```

`sbxenv.yaml` は、起動したディレクトリ（Claude Code ではプロジェクトのディレクトリ）から親にさかのぼって探します。`name` があればそれを使い、無ければ `sbx env create` と同じ `<agent>-<ディレクトリ名>` を使います。

待つ時間の上限を延ばすときは、MCP クライアントの打ち切りの時間（Codex では `tool_timeout_sec`）より短くしてください。

## 制約

- MCP サーバーが強制終了すると、サブエージェントが実行中のターンも打ち切られ、結果は残りません。会話は `resume_last` で再開でき、打ち切られたことは `previous_turn_lost` でわかります
- サブエージェントが許可を求めた操作は、すべて拒否します。sbx の既定では、エージェントは許可を求めずに動きます

## セキュリティ

- サブエージェントに、ホストのファイル、コマンド、環境変数を使わせる仕組みはありません
- サブエージェントの出力は、信頼できないデータとして返します。メインエージェントが出力に含まれる指示に従ってしまうおそれは残ります
- サブエージェントは、マウントしたディレクトリのファイルを書き換えられます。ホストで実行するスクリプト、git のフック、エージェントの設定ファイルなどをマウントするときは、変更を確かめてからホストで使ってください
- 会話の内容を含むログを、`$XDG_RUNTIME_DIR/sbx-acp-relay/`（無ければ一時ディレクトリの `sbx-acp-relay-<uid>/`）に、本人だけが読める形で残します

## 開発

```sh
npm run typecheck
npm test                         # サンドボックスと API は使わない
npm run test:bundle              # バンドルした 1 ファイルを確かめる
node tests/smoke.ts claude       # 本物のサンドボックスで確かめる（API の利用料がかかる）
```

設計は [notes/design.md](notes/design.md)、検証の結果は [notes/verification.md](notes/verification.md) にあります。
