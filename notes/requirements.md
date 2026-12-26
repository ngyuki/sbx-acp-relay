# 要件

この PoC が満たすべき要件と制約です。依頼の原文は [plan.md](plan.md) にあります。

## 背景と目的

Docker Sandboxes（`sbx`）の中の Claude Code を、ホスト側の Claude Code（メインエージェント）から操作したいと考えています。

似たことは、別の方式ですでに実装しています。

- [sbx-claude-relay](https://github.com/ngyuki/sbx-claude-relay)：ホストの stdio MCP サーバーが Agent SDK で、`sbx exec -i` の先のサンドボックス内の claude を stream-json で動かす方式

今回は、それとは違う「ACP（Agent Client Protocol）を使う方式」を検証します。サンドボックス内で `claude-agent-acp` を ACP エージェントとして動かし、ホスト側に ACP クライアントを置きます。

まず検証（PoC）を行い、結果を記録します。見込みがあれば設計をまとめます。本実装はまだしません。

## 想定する構成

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

- ホストの Claude Code は ACP のクライアントではないので、間に「ACP クライアントになる stdio の MCP サーバー」を置きます
- ACP はクライアントから話しかける方式で、エージェントが自分からホストにメッセージを送ることはできません

## 検証したいこと

1. `sbx exec -i` から `claude-agent-acp` を起動し、`initialize` → `session/new` → `session/prompt` でターンが完了すること
2. 同じセッションに続けてプロンプトを送り、会話の文脈が保たれること
3. `session/update` の通知で、途中経過（テキスト、ツールの実行）を受け取れること
4. `session/cancel` で実行中のターンを止められること
5. `session/request_permission` がホストに届き、許可と拒否を返せること
6. プロセスを止めて起動し直し、`session/load`（対応していれば）で会話を再開できること
7. stdin を閉じたとき、またホスト側のプロセスが強制終了したとき、サンドボックス内にプロセスが残るか
8. 1 ターンにかかる時間（sbx-claude-relay の検証結果と比べる）

## 運用上の要件

- サンドボックスは、このリポジトリの `sbxenv.claude.yaml` と `sbxenv.codex.yaml` で定義します
    - サンドボックス名は `sbx-acp-relay-claude`（Codex 用は `sbx-acp-relay-codex`）です
    - `sbx env create sbxenv.claude.yaml` のように PATH を明示して作ります（`~/.sbxenv.yaml` に依存しません）
    - ワークスペースは `workspace/` サブディレクトリだけをマウントし、ホストで実行するコードをサンドボックスから書き換えられないようにします
    - サンドボックスの作成・削除・作り直しはユーザーが行います
- 検証の計画は、実行する前にユーザーの承認を得ます
- API の利用料がかかる検証（エージェントにプロンプトを送るもの）は、実行前にユーザーの了承を得ます
- 検証のあとは、ホストとサンドボックスの両方でプロセスが残っていないことを確かめます

## セキュリティ上の制約

- ホスト側の ACP クライアントは、`fs/*`（ファイルの読み書き）と `terminal/*`（コマンドの実行）の capability を提供しない
    - 提供すると、サンドボックスからホストのファイルやコマンドに触れられるようになる
    - `initialize` で何を宣言したかを記録し、エージェントから呼ばれた場合はエラーを返すことも確かめる
- sbx 内からホスト上の任意のコマンドを実行できる仕組みを提供しない
- ホスト側の認証情報、環境変数、セッション履歴をサンドボックスに渡さない
- ポートの公開、ソケットのマウント、sbx のネットワーク制限の緩和はしない
- エージェントの出力は信頼できないデータとして扱い、ホストのシェルコマンドとして実行しない
- 認証情報やトークンをログに出力しない
