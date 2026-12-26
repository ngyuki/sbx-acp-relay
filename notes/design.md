# 設計（案）

`sbx-acp-relay` の方針案です。このリポジトリで本実装に進むことは決まりましたが、**実装はまだありません。** 方式を選んだ材料は [comparison.md](comparison.md) を参照してください。

名前を `sbx-agent-relay` ではなく `sbx-acp-relay` としたのは、relay の上位版ではなく、方式の違う別の選択肢だからです。Codex への対応とプロセスの片付けでは勝りますが、ホスト側の異常終了では実行中のターンを失い、kit も要ります。

最小の MCP サーバー（`experiments/mcp-poc/server.ts`）では、サブエージェントを 1 つに限って動作を確かめました（10 章）。

章立ては sbx-claude-relay（以下 relay）の `notes/design.md` に合わせています。文中の「〜章」は [verification.md](verification.md) の章を指します。

## 構成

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

- MCP サーバーは、サブエージェントごとに `sbx exec -i` の子プロセスと ACP の接続を 1 つずつ持ちます
- セッションの管理（ターンの待ち行列、所有者の排他、状態の保存）は relay の設計を引き継ぎ、サブエージェントとのやり取りを ACP に置き換えます

## 方針と理由

- ACP v1 と公式 SDK（`@agentclientprotocol/sdk`）を使います
    - 中断と許可の問い合わせを標準の仕様で扱えます（5 章、6 章）
    - v2 は Preview なので使いません（1 章）
- 起動するコマンドを差し替えられるようにします
    - Claude と Codex を同じクライアントで動かすためです（11 章）。モード、モデル、拒否したときの動きなど、エージェントごとの違いは 1 か所にまとめます
- デーモンは置かず、stdio の MCP サーバーだけで完結させます
    - 起動し直しても `session/resume` で再開でき、コストは約 1.4〜2.6 秒です（7 章、9 章、10 章）
- 再開には `session/load` ではなく `session/resume` を使います。履歴の再送が要らないためです（7 章）
- モードは sbx での既定（Claude は `bypassPermissions`、Codex は `agent-full-access`）のままにします。隔離は sbx に任せます
- kit のタグは固定します。アダプターの更新で挙動が変わるのを避けるためです

## 採用しなかった案

- `fs/*` と `terminal/*` をホストで提供する
    - サンドボックスからホストのファイルやコマンドに触れられるようになります
- `session/new` の `mcpServers` や MCP-over-ACP で、ホストのツールをサブエージェントに渡す
    - サンドボックスからホストを呼び返す経路になります
- ACP v2 を使う
    - Preview の段階で、v1 で必要なことはすべてできました
- ホストの Claude Code を ACP クライアントにする
    - Claude Code は ACP のクライアントではないので、間に MCP サーバーが要ります

## MCP ツール

| ツール   | 役割                                                       | 対応する ACP のメソッド                              |
|----------|------------------------------------------------------------|------------------------------------------------------|
| `start`  | サブエージェントを起動する。再開もできる                   | `initialize`、`session/new` または `session/resume`  |
| `send`   | メッセージを送り、最大 `wait_seconds` 秒だけ結果を待つ     | `session/prompt`                                     |
| `wait`   | ターンの完了を最大 `wait_seconds` 秒だけ待つ               | -（MCP サーバーが持つターンの状態を返す）            |
| `cancel` | 実行中のターンを中断する                                   | `session/cancel`                                     |
| `stop`   | サブエージェントを止める                                   | `session/cancel` のあと stdin を閉じる               |

- 時間内に終わらなければ、エラーではなく `status: "running"` を返します。MCP の呼び出しが無応答で打ち切られるのを避けるためです（relay の 9 章）
- `client_message_id` を冪等キーにして、二重送信を防ぎます（relay の 5 章）
- `session/prompt` の応答に最終応答の本文は無く、`agent_message_chunk` を集めて組み立てます
    - ツールの実行の前に出た途中の文を除くため、最後の `tool_call` より後の文を最終応答とします（10 章）

## プロセスの管理

- 止めるときは、実行中のターンを `session/cancel` で中断してから stdin を閉じます。終わらなければホストの `sbx exec` を止めます
- サンドボックス内の claude は数秒で消えるので（8 章）、relay にある PID ファイルでの掃除は、まず入れません
    - 止めた直後の数秒は古い claude が残っています。この間に同じセッションを再開しても問題が無いかは未検証です
- 同じ名前のサブエージェントは、relay と同じく所有者ファイル（MCP サーバーの PID）で排他します
- MCP サーバーが落ちると、実行中のターンは打ち切られます（8 章）。再開した後に、続きを頼み直す必要があります

## 不変条件

- ホストとサンドボックスの通信は `sbx exec` の stdin/stdout だけにする。ポートの公開、ソケットのマウント、ネットワーク設定の変更はしない
- `initialize` で `fs` と `terminal` を提供しないと宣言し、ハンドラーも登録しない。未知のリクエストには method not found を返す
- `session/new` と `session/resume` の `mcpServers` は空にする
- `sbx exec` に `-e` を付けず、ホストの環境変数を渡さない
- MCP サーバーの stdout には MCP のメッセージ以外を書かない。ログは stderr に出す
- 1 つのセッションで同時に送る `session/prompt` は 1 つだけにする（アダプターの `promptQueueing` は使わない）
- `send` と `wait` は上限を超えて待たない
- MCP の呼び出しのキャンセルでターンを止めない。止めるのは `cancel` と `stop` だけにする
- サブエージェントの応答は `untrusted_sub_agent_output` に入れて返す。表示するときは制御文字を除去する

## セキュリティ

- サブエージェントの応答、ツールのタイトル、差分、許可の選択肢は、すべて信頼できないデータとして扱い、ホストのコマンドとして実行しません
- 許可の問い合わせは、既定ではすべて拒否（`reject_once` の選択肢）で返します。既定のモードでは届かない想定なので、届いたら設定の誤りとみなします
- 認証まわりの通知（`auth/status_update` など）はログに残しません（2 章）
- ホストで実行するコードはマウントせず、サンドボックスから書き換えられないようにします
- サブエージェントの応答に含まれる指示によるプロンプトインジェクションのリスクは、relay と同じく残ります

## 今後の課題

- 未ログインの検出。`start` は成功し、最初の `send` で初めて失敗します（10 章）
- MCP サーバーやホストの Claude Code が強制終了したときの確認
- ツールの出力の扱い。Codex では標準の `content` に入らず、`_meta` の独自の項目に入ります（11 章）
- `nohup ... &` で切り離したプロセスの残留の確認
- バックグラウンドタスクがターンの後に終わったときの通知の扱い
- 許可の問い合わせをメインエージェントや人に回す仕組み
- 使わせたくないツールを指定する方法（relay の `SBX_RELAY_DENY_TOOLS` に当たるもの）
- ACP v2 が正式版になったときの移行
