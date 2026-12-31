# 検証用スクリプト

[notes/verification.md](../notes/verification.md) の各章の根拠になった検証スクリプト。再検証するときに使う。

- サンドボックスは、リポジトリのルートで `sbx env create sbxenv.claude.yaml` を実行して作る（作成、削除、作り直しはユーザーが行う）
- 検証するエージェントは環境変数 `ACP_AGENT` で選ぶ（`claude` か `codex`。既定は `claude`）
    - `codex` での結果は verification.md の 11 章にまとめている
    - `codex` のサンドボックスは `sbx env create sbxenv.codex.yaml` で作る。モデルは `ACP_MODEL` で指定できる（既定はエージェントの既定のモデル）
- サンドボックス名は環境変数 `SBX_SANDBOX` で変えられる（既定は `sbx-acp-relay-claude` か `sbx-acp-relay-codex`）
- 依存はリポジトリのルートで `npm install` して入れる
- Node の型ストリップで `.ts` を直接実行する（例：`node experiments/probe.ts`）
- 送受信した JSON-RPC は `$XDG_RUNTIME_DIR/sbx-acp-relay/*.jsonl` に記録する（認証まわりの中身は伏せる）。ホストを再起動すると消える
- エージェントにプロンプトを送るスクリプトは API の利用料がかかる
- `mcp-poc/` は検証の記録。`.mcp.json` には本実装を登録しているので、使うときは `--mcp-config` で別に指定する
- モデルは `configOptions` のエイリアス（`sonnet` など）で指定する。`claude-sonnet-5-5` のような ID は受け付けられない
- 実行したあとは、ホストとサンドボックスの両方でプロセスが残っていないことを確かめる

```sh
pgrep -af "sbx exec"
sbx exec sbx-acp-relay-claude ps -eo pid,ppid,etime,args
```

| ファイル              | 確かめること                                                                       | 章   | API 費用 |
|-----------------------|------------------------------------------------------------------------------------|------|----------|
| `lib/acp.ts`          | 共通部品。`sbx exec -i` の起動、ACP クライアント、ログ、プロセスの確認             | -    | -        |
| `lib/fake-agent.ts`   | `fs-deny.ts` 用の偽エージェント（ホスト内で動く）                                  | -    | -        |
| `fs-deny.ts`          | クライアントが `fs/*` と `terminal/*` を提供せず、呼ばれたらエラーを返すか         | 3 章 | なし     |
| `probe.ts`            | `initialize` と `session/new` の応答（capability、モード、設定項目）と起動時間     | 2 章 | なし     |
| `turns.ts`            | 複数ターンの文脈の維持と、`session/update` の種類                                  | 4 章 | あり     |
| `cancel.ts`           | `session/cancel` で実行中のターン（`sleep 60`）を止められるか                      | 5 章 | あり     |
| `permission.ts`       | `session/request_permission` が届き、拒否と許可を返せるか                          | 6 章 | あり     |
| `load.ts`             | 起動し直して `session/load` と `session/resume` で再開できるか                     | 7 章 | あり     |
| `cleanup.ts`          | stdin を閉じる、SIGKILL、バックグラウンドタスクの各場合に、プロセスが残るか        | 8 章 | あり     |
| `bench.ts`            | 起動と 1 ターンの時間（sbx-claude-relay の 6 章と同じ質問）                        | 9 章 | あり     |
| `mcp-poc/server.ts`   | 最小の stdio MCP サーバー。`.mcp.json` からホストの Claude Code が起動する         | 10 章| あり     |
| `mcp-poc/smoke.ts`    | MCP サーバーのツールを、プロンプトを送らずに呼べるか                               | 10 章| なし     |
| `clone-mode.ts`       | clone モードで、コミットの受け取りと `sbx stop` の後の再開ができるか               | 13 章| あり     |

clone モードを確かめるときは、検証専用の git リポジトリを用意し、その `sbxenv.yaml` で `workspace` を次のように書いてサンドボックスを作る。

```yaml
workspace:
  path: ${{ env.projectDir }}
  clone: true
```

`tests/smoke.ts` も使う。作業ディレクトリの `smoke-claude/` と `smoke-codex/` を、あらかじめコミットしておく（クローンにはコミット済みのものしか入らないため）。

```sh
SBX_ACP_RELAY_SANDBOX=<name> SMOKE_WORKSPACE=<repo> node tests/smoke.ts claude
node experiments/clone-mode.ts claude <name> <repo>
```
