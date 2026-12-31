# 検証結果

sbx 内で `claude-agent-acp` を ACP エージェントとして動かし、ホストから ACP クライアントで操作する方式についての、調査と実測の結果です。背景と要件は [requirements.md](requirements.md)、検証の計画は [plan.md](plan.md) を参照してください。

- 数値と挙動は、検証日と「環境」の節に書いたバージョンでのものです
- 再検証には `experiments/` のスクリプトを使います（スクリプトと章の対応は `experiments/README.md`）
- 新しく実測したことは、章を追加して記録します
- プロジェクト名は検証のあとに `sbx-acp-relay` に変えました。1〜11 章のサンドボックス名（`sbx-claude-acp`、`sbx-codex-acp`）は、検証したときの名前です。`sbxenv.yaml` も `sbxenv.claude.yaml` に変えたので、今は `sbx env create sbxenv.claude.yaml` で作ります

検証日：2026-12-24

## まとめ

ホストの Claude Code から、ACP クライアントになる MCP サーバーを通して、sbx 内の Claude Code を操作できました。

| #   | 検証項目                           | 結果   | 実測値と根拠                                                                                                | 章       |
|-----|------------------------------------|--------|-------------------------------------------------------------------------------------------------------------|----------|
| 1   | 起動からターンの完了まで           | 可     | `session/prompt` が `stopReason: "end_turn"` で返る。起動は合計 1.3〜1.5 秒（作成直後の初回は約 4.2 秒）    | 2、4、9  |
| 2   | 文脈の維持                         | 可     | 5 ターンとも同じプロセスで、4 ターン目に最初の識別子を答えた                                                | 4        |
| 3   | 途中経過の受け取り                 | 可     | テキスト（`agent_message_chunk`）とツールの実行（`tool_call`、`tool_call_update`）が届いた                  | 4        |
| 4   | 実行中のターンの中断               | 可     | `session/cancel` から 64ms で `cancelled`。`sleep 60` も止まり、会話を続けられた                            | 5        |
| 5   | 許可の問い合わせ                   | 可     | 拒否と許可のどちらも効いた。sbx の既定の `bypassPermissions` では届かず、`default` への切り替えが要る       | 6        |
| 6   | 起動し直しての再開                 | 可     | `session/load`（732ms）と `session/resume`（595ms）の両方で合言葉を答えた                                   | 7        |
| 7   | プロセスの残留                     | 残らず | stdin を閉じても SIGKILL でも約 3〜4 秒で消えた。`nohup ... &` は未検証                                     | 8        |
| 8   | 1 ターンの時間                     | 同程度 | 3〜5 ターン目が 829〜1070ms（sbx-claude-relay は 650〜832ms）                                               | 9        |
| -   | `fs/*` と `terminal/*` を出さない  | 可     | 呼ばれたら `-32601` を返す。claude-agent-acp からは呼ばれなかった                                           | 3        |
| 9   | ホストの Claude Code から呼び出し  | 可     | 起動、送信、待機、中断、停止、再開を MCP ツールでできた                                                     | 10       |

Codex（`codex-acp`）でも、同じスクリプトと MCP サーバーで同じ項目がすべてできました（11 章）。

sbx-claude-relay との比較は [comparison.md](comparison.md)、設計は [design.md](design.md) にあります。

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

## 4. 複数ターンと途中経過（実測）

スクリプトは `experiments/turns.ts` です。モデルは `sonnet` に固定しました（`session/set_config_option` の `model`）。

識別子のシナリオ（sbx-claude-relay の 3 章と同じ）に、ツールを使う 1 ターンを足して実行しました。

| Turn | answer                        | claude PID | stopReason | wall ms | ttft ms |
|------|-------------------------------|------------|------------|---------|---------|
| 1    | `k7Qm2xVp9RtL`                | 324        | `end_turn` | 2624    | 2398    |
| 2    | `k7Qm2xVp9RtL`                | 324        | `end_turn` | 2086    | 1992    |
| 3    | `LtR9pVx2mQ7k`                | 324        | `end_turn` | 1606    | 1590    |
| 4    | `k7Qm2xVp9RtL / LtR9pVx2mQ7k` | 324        | `end_turn` | 1688    | 1569    |
| 5    | `ls -la` の結果（`.gitkeep`） | 324        | `end_turn` | 3958    | 3915    |

- `session/prompt` の応答（`stopReason`）でターンの完了を判定できます。応答には `usage`（`inputTokens` `outputTokens` `cachedReadTokens` `cachedWriteTokens`）が入っていました
- すべてのターンで claude のプロセスが同じで、会話の文脈が保たれました
- 届いた `session/update` の種類は以下のとおりです
    - `agent_message_chunk`：回答の本文（細切れ）
    - `tool_call`：ツールの実行の開始（`title: "Terminal"`、`kind: "execute"`、`status: "pending"`）
    - `tool_call_update`：ツールの入力の確定、進捗、結果（`status: "completed"` と、出力を含む `content`）
    - `usage_update`：トークンの使用量
    - `available_commands_update`：使えるスラッシュコマンドの一覧（`session/new` の直後）
    - `session_info_update`：セッションのタイトルなど（1 ターン目）
- Bash はサンドボックス内で claude 自身が実行しました。クライアントは `terminal` を宣言していないので、`terminal/*` は呼ばれませんでした（届いたリクエストは 0 件）

## 5. 実行中のターンの中断（実測）

スクリプトは `experiments/cancel.ts` です。

- Bash で `sleep 60 && echo done` を実行している最中に `session/cancel`（通知）を送ると、64ms で `session/prompt` が `stopReason: "cancelled"` で返りました
- 最後の `tool_call_update` は `status: "failed"` でした
- サンドボックス内の `sleep 60` は、中断の 1 秒後には残っていませんでした
- 中断の後も同じセッションで続けられ、エージェントは「直前のコマンドは中断された」と答えました
- `session/cancel` は ACP の仕様にある標準の通知です。sbx-claude-relay のように、文書化されていない `control_request` や SDK の内部に頼らずに済みます

## 6. 許可の問い合わせ（実測）

スクリプトは `experiments/permission.ts` です。

- sbx の既定では `bypassPermissions` のため、問い合わせは来ません（2 章）。`session/set_mode` で `default` に切り替えてから試しました（応答は `{}`）
- Write ツールの実行前に、`session/request_permission` がホストに届きました
    - `toolCall` には `kind: "edit"`、`title: "Write perm-deny.txt"`、書き込む内容の `diff`、`locations`、`rawInput` が入っていました
    - `options` は `allow-once`（`allow_once`）、`allow-with-updates`（`allow_always`、このセッションの編集をすべて許可）、`reject`（`reject_once`）の 3 つでした
- `reject` を返すと書き込みは行われず、エージェントは「User refused permission to run tool」と報告しました。ファイルは作られませんでした
- `allow-once` を返すと書き込まれ、ワークスペースにファイルができました
- 問い合わせは ACP の標準のリクエストで、`sbx exec` の stdin/stdout を通って届きます

## 7. 起動し直しての再開（実測）

スクリプトは `experiments/load.ts` です。

1 つ目のプロセスで合言葉を覚えさせて stdin を閉じ、新しい `sbx exec` で 2 通りの方法で再開しました。

| 方法             | 応答までの時間 | 履歴のリプレイ                                       | 合言葉 |
|------------------|----------------|------------------------------------------------------|--------|
| `session/load`   | 732ms          | `user_message_chunk` 1 件、`agent_message_chunk` 1 件 | 答えた |
| `session/resume` | 595ms          | なし                                                 | 答えた |

- 会話の履歴はサンドボックス内の `~/.claude` に残るので、プロセスを起動し直しても同じ `sessionId` で再開できます
- `session/load` は、再開する前に過去のやり取りを `session/update` で送り直します。画面に履歴を表示するクライアント向けです
- `session/resume` はリプレイ無しで再開します。MCP サーバーから使うならこちらで足ります
- `session/list` で、ワークスペースのセッションの一覧も取れました
- アダプターは claude を `--resume=<sessionId>` で起動していました（sbx-claude-relay の再開と同じ仕組みです）

## 8. プロセスの片付け（実測）

スクリプトは `experiments/cleanup.ts` です。ホスト側の止め方ごとに、サンドボックス内のプロセスを 1 秒ごとに確かめました。

| ケース                                       | ホストの `sbx exec` の終了 | サンドボックス内                                      |
|----------------------------------------------|----------------------------|-------------------------------------------------------|
| (a) アイドル中に stdin を閉じる              | 終了コード 0               | claude が PPID 1 で約 4 秒残り、その後消えた          |
| (b) ターン中（`sleep 30`）に stdin を閉じる  | 0.1 秒で終了コード 0       | claude が約 4 秒残り、その後消えた。`sleep` も消えた  |
| (c) ターン中（`sleep 30`）に SIGKILL         | SIGKILL                    | claude が約 4 秒残り、その後消えた。`sleep` も消えた  |
| (d) `run_in_background` の `sleep 90` がある | 0.7 秒で終了コード 0       | claude が約 3 秒残り、その後消えた。`sleep 90` も消えた |

- どのケースでも、ラッパーとアダプターはすぐに終わりました。claude は親を失って PPID 1 になり、数秒後に終わりました（アダプターが SDK の `close()` で claude を止め、claude が後片付けをしてから終わるためと思われます）
- ターン中に stdin を閉じると、ターンは完了せずに打ち切られます。sbx-claude-relay（3 章）では claude がターンを最後まで終えてから終了したので、動きが違います
- `run_in_background` のタスクがあっても、claude はタスクを止めて終わりました。sbx-claude-relay（3 章）では EOF の後もタスクが終わるまで（約 700 秒）claude が残ったので、これも違います
- ホストの `sbx exec` を SIGKILL しても、stdin の EOF がサンドボックスに届くので、同じように片付きました
- `nohup ... &` で切り離したプロセスは試していません。claude の子ではなくなるので、sbx-claude-relay と同じく残ると思われます

## 9. 起動と 1 ターンの時間（実測）

スクリプトは `experiments/bench.ts` です。sbx-claude-relay の 6 章と同じ質問（ツールを使わない短い質問を 5 ターン）を、モデル `sonnet` で 2 回実行しました。

起動にかかった時間は以下のとおりです。

| 回 | `initialize`（`sbx exec` 込み） | `session/new` | モデルの設定 | 合計   |
|----|---------------------------------|---------------|--------------|--------|
| 1  | 797ms                           | 425ms         | 55ms         | 1276ms |
| 2  | 945ms                           | 519ms         | 49ms         | 1514ms |

- 2 章では `session/new` に 3288ms かかりました。サンドボックスを作った直後の最初の起動だったためと思われます

1 ターンにかかった時間は以下のとおりです（1 回目）。

| turn | wall ms | ttft ms | cache_read | cache_create |
|------|---------|---------|------------|--------------|
| 1    | 1603    | 1437    | 28164      | 17876        |
| 2    | 1627    | 1602    | 46040      | 12882        |
| 3    | 1019    | 919     | 58922      | 54           |
| 4    | 876     | 761     | 58976      | 21           |
| 5    | 1070    | 937     | 58997      | 745          |

- 2 回目もほぼ同じでした（3〜5 ターン目は 829〜1025ms）
- sbx-claude-relay の常駐方式（6 章の B）は 3〜5 ターン目が 650〜832ms でした。日も時間帯も違うので推論時間のばらつきを含みますが、同じ程度です
- ACP の応答には claude の `duration_ms` が無いので、relay の 6 章のように「wall − duration_ms」でオーバーヘッドを出せません。wall と ttft の差は 25〜170ms でした
- キャッシュされるトークンが relay（約 41000）より多く、約 59000 でした。アダプターが足すシステムプロンプトやツールの分と思われます
- 都度起動に比べて有利なのは relay と同じです。起動し直す場合のコストは、`sbx exec` + `initialize` + `session/resume` で約 1.4〜1.6 秒です（7 章、本章）

## 10. ホストの Claude Code からの操作（実測）

サーバーは `experiments/mcp-poc/server.ts` です。2026-12-26 に、ホストの Claude Code 2.1.358（モデルは `sonnet`）、sbx 内の Claude Code 2.1.358、ホストの Node v26.12.1 で確かめました。

ACP クライアントになる最小の stdio MCP サーバーを作り、`.mcp.json` に登録しました。ホストの Claude Code は `claude -p` で起動し、使えるツールをこの MCP サーバーの 5 つに絞りました。対話モードの Claude Code では試していません。

| 手順 | ツール   | 内容                                         | 結果                                                    |
|------|----------|----------------------------------------------|---------------------------------------------------------|
| 1    | `start`  | 新しいセッション                             | 3033ms で起動                                           |
| 2    | `send`   | 合言葉を覚えさせる                           | 1480ms で `end_turn`                                    |
| 3    | `send`   | 一文書いてから `echo` を実行し、結果を答える | 2524ms で `end_turn`。合言葉と `echo` の出力を答えた    |
| 4    | `send`   | `sleep 60` を実行（`wait_seconds: 5`）       | 5 秒で `status: "running"`                              |
| 5    | `wait`   | 待つ（`wait_seconds: 3`）                    | `status: "running"`                                     |
| 6    | `cancel` | 中断                                         | 43ms で `cancelled`                                     |
| 7    | `stop`   | 停止                                         | 終了コード 0                                            |
| 8    | `start`  | 手順 1 のセッションを再開                    | 2622ms で起動                                           |
| 9    | `send`   | 合言葉を聞く                                 | 1411ms で `end_turn`。合言葉を答えた                    |
| 10   | `stop`   | 停止                                         | 終了コード 0                                            |

- 起動は 2.6〜3.0 秒で、9 章の 1.3〜1.5 秒より長くかかりました。原因は調べていません
- 最終応答は、最後の `tool_call` より後の `agent_message_chunk` をつないだものとしました。手順 3 では、ツールの実行前に出た「これから確認します。」が除かれ、最後の文だけが返りました
    - ツールの実行の前後で `messageId` も変わっていました。最後の `messageId` の文だけを取り出す方法も使えそうです
- 終わったあと、ホストに `sbx exec` と MCP サーバー、サンドボックスにラッパー、アダプター、claude、`sleep` のどれも残っていませんでした
- MCP サーバーやホストの Claude Code を強制終了する場合は、この構成では試していません（`sbx exec` の SIGKILL は 8 章）

最初に試したときは、サンドボックス内の claude が未ログインでした。`initialize` と `session/new` は成功し、`session/prompt` で初めて `-32000 Authentication required` が返りました。起動の成功だけでは、認証できているとは判断できません。サンドボックスを作り直すと解消しました（原因は特定できていません）。

## 11. codex-acp での検証（実測）

2〜10 章と同じスクリプトを `ACP_AGENT=codex` で実行し、Codex でも同じ仕組みで操作できるかを 2026-12-26 に確かめました。

| 項目           | 値                                                               |
|----------------|------------------------------------------------------------------|
| サンドボックス | `sbx-codex-acp`（`sbxenv.codex.yaml`。`agent: codex`）           |
| kit            | `docker.io/sbx/codex-acp:2.18.0`（mixin）                        |
| Codex CLI      | 0.180.0                                                          |
| モデル         | 既定の `gpt-6.3-astra`（`reasoning_effort` は既定の `low`）      |

ホスト側のクライアントは、起動するコマンド、モードの名前、モデルの設定を差し替えただけで動きました。

| 検証項目                 | 結果   | 実測値                                                                                            |
|--------------------------|--------|---------------------------------------------------------------------------------------------------|
| 起動                     | 可     | `initialize` と `session/new` の合計が 1.1〜1.2 秒（作成直後の初回は約 2.2 秒）                   |
| 複数ターンの文脈         | 可     | 識別子のシナリオに正しく答えた。5 ターンとも同じプロセス                                          |
| 途中経過                 | 可     | `agent_message_chunk`、`tool_call`、`tool_call_update` などが届いた                               |
| 中断                     | 可     | 104ms で `cancelled`。`sleep 60` も止まり、会話を続けられた                                       |
| 許可の問い合わせ         | 可     | モードを `read-only` にすると届いた。拒否すると書き込まれず、許可すると書き込まれた               |
| 再開                     | 可     | `session/load`（308ms）と `session/resume`（329ms）の両方で合言葉を答えた                         |
| プロセスの片付け         | 残らず | 下の表を参照                                                                                      |
| ホストの Claude Code     | 可     | 10 章と同じ 10 手順がすべて通った。起動 1.1〜1.2 秒、中断 82ms                                    |

`fs/*` と `terminal/*` は、Codex からも呼ばれませんでした。

プロセスの片付け（`cleanup.ts`）の結果は以下のとおりです。

| ケース                                            | ホストの `sbx exec` の終了 | サンドボックス内                       |
|---------------------------------------------------|----------------------------|----------------------------------------|
| (a) アイドル中に stdin を閉じる                   | 終了コード 0               | 何も残らなかった                       |
| (b) ターン中（`sleep 30`）に stdin を閉じる       | 2.1 秒で終了コード 0       | 何も残らなかった                       |
| (c) ターン中（`sleep 30`）に SIGKILL              | SIGKILL                    | アダプターが約 3 秒残り、その後消えた  |
| (d) バックグラウンドのターミナルの `sleep 90`     | 2.1 秒で終了コード 0       | 何も残らなかった。`sleep 90` も消えた  |

速さ（`bench.ts`。2 回）は以下のとおりです。

| 回 | 起動の合計 | 1 ターン目 | 2〜5 ターン目 |
|----|------------|------------|---------------|
| 1  | 1194ms     | 4046ms     | 2487〜3107ms  |
| 2  | 1139ms     | 2491ms     | 2084〜2535ms  |

- 1 ターンは Claude（`sonnet`、3〜5 ターン目が 829〜1070ms）より長くかかりました。モデルが違うので、アダプターの速さの差とは言えません

### Claude との違い

- プロセスは `codex-acp` と `codex app-server` の 2 段です。Claude のようなラッパーはありません
- モードの名前が違います。Codex は `read-only`、`workspace-write`、`agent`、`agent-full-access` で、サンドボックスでの既定は `agent-full-access` でした
- 許可を拒否すると、Codex ではターンが `cancelled` で終わりました。選択肢の id が `cancel`（種類は `reject_once`）で、「拒否して続ける」選択肢はありませんでした。Claude ではターンが続き、拒否されたことを報告しました
- ツールの出力は、標準の `content` ではなく `_meta.terminal_output_delta` に入っていました。`content` はターミナルの参照だけです。クライアントが `terminal: false` を宣言していても同じでした
- `tool_call` の `title` には、実行したコマンドがそのまま入ります。Claude では `Terminal` でした
- `codex app-server` の統計の送信先（`ab.chatgpt.com`）への接続を sbx のネットワーク制限が拒否し、stderr にエラーが出ました。許可はしていません。検証には影響しませんでした

## 12. 本実装の動作確認（実測）

`src/` の MCP サーバーを、2026-12-26 に本物のサンドボックスで確かめました。

### MCP サーバーの一連の操作

スクリプトは `tests/smoke.ts` です。Claude（`sonnet`）と Codex（`gpt-6.3-astra`）のどちらでも、すべて成功しました。

- `cwd` に指定したサブディレクトリで動き、`resume_last` で再開すると同じディレクトリになりました
- 最終応答には、ツールの実行前の文が入りませんでした
- `send` の待ち時間切れで `running` が返り、`cancel` でターンと `sleep 60` が止まりました
- `stop` の直後に、サンドボックスにプロセスは残っていませんでした。すぐに `resume_last` で再開でき、文脈も残っていました
- ターンの実行中に MCP サーバーを SIGKILL し、すぐに別の MCP サーバーから再開できました。`previous_turn_lost: true` が返り、文脈も残っていました
- 終わったあと、サンドボックスにプロセスは残りませんでした
- `start` は 4.3〜8.1 秒かかりました。作業ディレクトリを確かめる `sbx exec` の分が増えたことと、2 つのサンドボックスを同時に動かしたことによると思われます（内訳は測っていません）

### ホストの Claude Code と Codex からの呼び出し

`claude -p`（2.1.358）と `codex exec`（0.164.0）から、`start`、`send` 2 回、`stop` を呼び、どちらも成功しました。対話モードの Codex と Claude Code でも、問題なく使えることを利用者が確かめました。

Codex で分かったことは以下のとおりです。

- `.codex/config.toml` は、信頼していないプロジェクトでは読み込まれず、ツールが見つかりませんでした。検証では、`-c` で MCP サーバーを指定しました
- MCP ツールの呼び出しには承認が要ります。`codex exec` では `MCP tool call requires approval, but approval policy is never` で失敗しました。`default_tools_approval_mode = "approve"` をこのサーバーに指定すると呼べました
- MCP ツールは最初の一覧に無く、モデルがツールを検索して見つける形でした。「ほかのツールを使わない」と指示すると、見つけられませんでした
- `XDG_RUNTIME_DIR` は引き継がれず、作業ファイルは `/tmp/sbx-acp-relay-<uid>/` に作られました
- `cwd` を指定しないと、`codex` を起動したディレクトリで MCP サーバーが動きました
- 300 秒での打ち切りは、ソースで確かめただけで、実測していません

### watch とバンドル

- 専用の tmux サーバーの中で `start` を呼ぶと、ペインが開きました。Claude と Codex のどちらでも、指示、途中の文、実行したコマンドと出力、最終応答が表示されました。`stop` のあと、ペインは自動で閉じました
- `npm run bundle` でまとめた 1 ファイル（約 1.6 MB）を、ほかのファイルが無いディレクトリに写しても、MCP サーバーと `watch` が動きました

### 設定の変更後の再確認

コマンドライン引数でも設定できるようにしたあと、サンドボックスを作り直した状態で、2026-12-27 に `tests/smoke.ts` をもう一度実行しました。Claude と Codex を同時に動かし、どちらもすべて成功しました。

- 中断は Claude が 95ms、Codex が 122ms でした
- `start` は 2.1〜13.9 秒かかりました。長かったのはどちらも最初の 1 回（9.9 秒と 13.9 秒）で、止まっていたサンドボックスの起動を含みます
- 終わったあと、サンドボックスにプロセスは残りませんでした

## 13. clone モードのサンドボックス（実測）

検証日：2026-12-31

`workspace.clone: true`（`sbx create --clone` と同じ）で作ったサンドボックスでも使えるかを、Claude と Codex で確かめました。スクリプトは `tests/smoke.ts` と `experiments/clone-mode.ts` です。検証専用のリポジトリを clone 元にし、そのルートを `workspace.path` に指定しました。

- 環境：sbx v0.57.0、sbx 内 Claude Code 2.1.358（`sonnet`）、`codex` コマンド 0.180.0（モデルは `gpt-6.3-astra`）。kit は `sbxenv.claude.yaml`、`sbxenv.codex.yaml` と同じです

### clone モードの基本動作

- クローンは、サンドボックスの中でも**ホストと同じ絶対パス**に置かれました。`sbx exec` の既定の作業ディレクトリもここで、`-w` にホストのパスをそのまま渡せました
- clone 元は `/run/sandbox/source` に読み取り専用でマウントされ、書き込みは `Read-only file system` で失敗しました
- クローンに入るのはコミット済みの内容だけでした。未コミットの変更、未追跡のファイル、ignore されたファイルは入りません。ただし `/run/sandbox/source` からはどれも読めました
- サンドボックスの作成後にホストで足したコミット、ディレクトリ、worktree は、クローンには現れませんでした。ホストの worktree のパスを `-w` に渡すと、終了コード 127 で失敗しました
    - 今回の clone 元にはリモートが無く、クローンの `origin` は `/run/sandbox/source` でした。クローンの中で `git fetch origin` をすると、ホストで足したコミットを取り込めました。clone 元にリモートがある場合は確かめていません
- クローンの中で作った worktree は `-w` に使えました
- クローンのコミットの作者名は `agent` でした
- ホストのリポジトリには `sandbox-<サンドボックス名>` の git remote が追加され、`git fetch` でクローンのコミットを受け取れました
    - `sbx stop` をすると remote は外れ、次の起動で戻ります。取得したコミットは `refs/sandboxes/<サンドボックス名>/` にも残りました

### sbx-acp-relay の結果

`src/` を変えずに、Claude と Codex のどちらでもすべて成功しました。

- `tests/smoke.ts` の全項目が通りました（`SMOKE_WORKSPACE` に clone 元のパスを指定）。`cwd` の指定、中断、`resume_last`、MCP サーバーを SIGKILL した後の再開を含みます
- サブエージェントにコミットさせ、ホストで `git fetch` して受け取れました。ホストの作業ツリーは変わりませんでした
- `stop` のあと `sbx stop` でサンドボックスを止めても、`resume_last` で会話を再開でき、クローンのファイルも残っていました

### わかったこと

- `cwd` にはホストのパスを渡せますが、指すのはホストのディレクトリではなくクローンです。クローンに無いディレクトリ（ホストで後から作った worktree など）は使えません
- サブエージェントの変更はホストの作業ツリーに現れません。コミットさせて `git fetch sandbox-<サンドボックス名>` で受け取る必要があります
- リポジトリのサブディレクトリを `workspace` に指定した場合（このリポジトリの `sbxenv.*.yaml` の形）の clone モードは、確かめていません

## 14. MCP サーバーからのスキル配布（実測）

2026-12-31、Claude Code 2.1.358、`@modelcontextprotocol/server` 2.6.0、Node 26 で確認しました。

- バンドルした 1 ファイルを `--mcp-config` で登録し、対話モードの Claude Code（tmux の中、手動の権限モード）を起動すると、サーバーからスキルが 1 つ見つかりました（デバッグログの `Found 1 skill via skills/list`、`protocolEra` は `modern`）
- `/sbx-acp-relay:sbx-acp-relay` でスキルを呼び出せました。続けて `status`、`start`、`send`、`stop` を呼び、サブエージェントの答えが返りました（サンドボックス側は Claude）
- `tests/server.test.ts` で、src とバンドルの両方について次を確かめています
    - 2026-07-28 のクライアントから見えるスキルの本文が、`SKILL.md` と一致する
    - `--no-skills` では拡張を宣言しない。ツールは使える
    - 古いプロトコルのクライアントからも、ツールの一覧と呼び出しができる
    - 受信バッファの上限（10 MiB）を超えるデータで SDK が接続を閉じると、プロセスが終わる。`onclose` の処理が無いと、stdin が開いている間は残り続けた
- Codex からの接続と、Codex がスキルを読むかどうかは確かめていません
