# 検証結果

sbx 内で `claude-agent-acp` を ACP エージェントとして動かし、ホストから ACP クライアントで操作する方式についての、調査と実測の結果です。背景と要件は [requirements.md](requirements.md)、検証の計画は [plan.md](plan.md) を参照してください。

- 数値と挙動は、検証日と「環境」の節に書いたバージョンでのものです
- 再検証には `experiments/` のスクリプトを使います（スクリプトと章の対応は `experiments/README.md`）
- 新しく実測したことは、章を追加して記録します

検証日：2026-12-24

## 環境

| 項目                         | 値                                                  |
|------------------------------|-----------------------------------------------------|
| ホスト Claude Code           | 2.1.352                                             |
| sbx 内 Claude Code           | 2.1.357                                             |
| sbx                          | v0.56.0                                             |
| ホスト Node                  | v26.14.0                                            |
| sbx 内 Node（kit が入れる）  | v24.24.0                                            |
| kit                          | `docker.io/sbx/claude-acp:0.119.2`（mixin）         |
| claude-agent-acp             | 0.119.2                                             |
| ACP SDK（ホスト側）          | `@agentclientprotocol/sdk` 2.16.0                   |
| サンドボックス               | `sbx-claude-acp`                                    |

サンドボックスはプロジェクトの `sbxenv.yaml` から以下のコマンドで作成します。PATH を明示すると `~/.sbxenv.yaml` は読まれません。

```sh
sbx env create .
```

- `sbxenv.yaml` で `agent: claude` に `kits: [docker.io/sbx/claude-acp:0.119.2]` を足しています
- `workspace: ${{ env.projectDir }}/workspace` で、ホストで実行するコード（`experiments/`）をサンドボックスから書き換えられないようにしました
- ホストのユーザー設定（CLAUDE.md、スキルなど）はマウントしていません

## 1. 公式情報の調査

2026-12-23 時点で、Docker と claude-agent-acp の公式の情報を調べた結果です。

- kit
    - `docker/sbx-kits-contrib` の `claude-acp` は Docker Hardened Images のカタログ（`docker-hardened-images/catalog` の `image/claude-acp`）に移管されていました。OCI 参照は `docker.io/sbx/claude-acp` で、`claude` を提供する kit に足す mixin です
    - Codex 版は `docker.io/sbx/codex-acp` です（同じく DHI に移管）
    - kit は `@agentclientprotocol/claude-agent-acp` を `/opt/claude-agent-acp` に入れ、`/usr/local/bin/claude-agent-acp` にラッパー（`claude-agent-acp-wrapper.mjs`）を置きます。SDK 同梱の claude は削除し、サンドボックス内の `claude` を `CLAUDE_CODE_EXECUTABLE` で使わせます
    - ラッパーは SIGINT / SIGTERM / SIGHUP をアダプターに転送し、stdin の EOF でアダプターの stdin を閉じます。`session/set_model` を `session/set_config_option` に読み替え、誤った「未ログイン」の通知を捨てます
- claude-agent-acp 0.119.2
    - Agent SDK 0.3.355 と ACP SDK 2.15.0 の上に作られています。Claude Code 2.1.327 以上が必要です
    - ACP v1 が既定です。v2 は Preview で、`initialize` で 2 以上を要求したクライアントにだけ v2 で応えます
- ACP の TypeScript SDK は `@agentclientprotocol/sdk`（2.16.0）です。既定の import は ACP v1 です

## 2. initialize と session/new（実測）

スクリプトは `experiments/probe.ts` です。プロンプトは送っていないので、API の利用料はかかりません。

起動コマンドは以下のとおりです。`-e` は付けず、ホストの環境変数はサンドボックスに渡していません。

```sh
sbx exec -i --no-progress sbx-claude-acp claude-agent-acp
```

クライアントが `initialize` で宣言した capability は以下のとおりです（SDK が `auth.terminal: false` を足して送りました）。

```json
{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}
```

エージェントの応答（v1）は以下のとおりです。

- `protocolVersion: 1`、`agentInfo.version: 0.119.2`
- `loadSession: true`
- `sessionCapabilities`：`additionalDirectories` `close` `delete` `fork` `list` `options` `resume` `status` `systemPrompt` `title`
- `promptCapabilities`：`image` と `embeddedContext`
- `mcpCapabilities`：`http` `sse` `acp`（MCP-over-ACP。今回は使いません）
- `_meta.claudeCode.promptQueueing: true`、最上位の `_meta` に `sessionRead` と `steering`
- `authMethods` は空でした（sbx の認証がそのまま使われます）

`session/new`（`cwd` はワークスペース、`mcpServers` は空）の応答は以下のとおりです。

- モードは `default`（Manual）、`acceptEdits`、`plan`、`auto`、`bypassPermissions` の 5 つで、現在値は `bypassPermissions` でした（sbx の既定の設定を引き継いでいます）
- 設定項目（`configOptions`）は `model`（`default` `opus` `fable` `sonnet` `haiku`）、`effort`、`ultracode`、`mode` です。モデルはエイリアスで指定します
- `session/new` の直後に `available_commands_update` の通知が届きました

サンドボックス内のプロセスは 3 段になっていました。

```text
504     0  node /usr/local/bin/claude-agent-acp                          # kit のラッパー
512   504  node .../claude-agent-acp/dist/index.js                       # アダプター
525   512  /home/agent/.local/bin/claude --output-format stream-json ... --permission-prompt-tool=stdio
           --disallowedTools=AskUserQuestion --permission-mode=bypassPermissions --replay-user-messages ...
```

- claude はアダプターから stream-json と `--permission-prompt-tool=stdio` で起動されます。sbx-claude-relay と同じく、Agent SDK が中で claude を動かす形です
- `bypassPermissions` のとき、アダプターの stderr に「`canUseTool` は呼ばれない」という SDK の警告が出ました。許可の問い合わせを検証するには、モードを切り替える必要があります（6 章）

時間は以下のとおりです。

| 項目                                 | 時間    |
|--------------------------------------|---------|
| `initialize`（`sbx exec` の起動込み）| 894ms   |
| `session/new`                        | 3288ms  |
| stdin を閉じてから終了するまで       | 461ms   |

- `session/new` の大半（約 3.2 秒）は、アダプターの stderr のログでは `sdk-initialize`（claude の起動と初期化）でした

終了と残留は以下のとおりです。

- アイドル中に stdin を閉じると、終了コード 0 で終わりました。サンドボックス内にラッパー、アダプター、claude のどれも残りませんでした
- ACP v2 を要求した `initialize` は `-32602 Invalid params` で拒否されました。クライアントが v1 の SDK で v1 の形のパラメーターを送ったためと思われます。v2 はこれ以上検証していません

ログについて：

- `auth/status_update` と `_auth/status_update` の通知が届きました。ログでは中身を伏せています

## 3. fs と terminal を提供しないこと（実測）

スクリプトは `experiments/fs-deny.ts` です。サンドボックスと API は使いません。

- 2 章の `initialize` の宣言どおり、claude-agent-acp からは `fs/*` も `terminal/*` も呼ばれませんでした（クライアントに届いたリクエストは 0 件）
- 本物のエージェントにわざと呼ばせる方法は無いため、ホスト内で動く偽エージェント（`experiments/lib/fake-agent.ts`）を同じクライアントにつなぎ、プロンプトの処理中に `fs/read_text_file`、`fs/write_text_file`、`terminal/create` を呼ばせました
    - 3 つとも `-32601`（Method not found）が返りました
    - クライアントはこれらのハンドラーを登録しておらず、届いたリクエストを記録して SDK の既定のエラーを返すだけです
    - 偽エージェントが受け取った `clientCapabilities` は `fs.readTextFile: false`、`fs.writeTextFile: false`、`terminal: false` でした
