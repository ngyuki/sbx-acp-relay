# 検証用スクリプト

[notes/verification.md](../notes/verification.md) の各章の根拠になった検証スクリプト。再検証するときに使う。

- サンドボックスは、リポジトリのルートで `sbx env create .` を実行して作る
- サンドボックス名は環境変数 `SBX_SANDBOX` で変えられる（既定は `sbx-claude-acp`）
- 依存はリポジトリのルートで `npm install` して入れる
- Node の型ストリップで `.ts` を直接実行する（例：`node experiments/probe.ts`）
- 送受信した JSON-RPC は `$XDG_RUNTIME_DIR/sbx-claude-acp/*.jsonl` に記録する（認証まわりの中身は伏せる）
- エージェントにプロンプトを送るスクリプトは API の利用料がかかる

| ファイル              | 確かめること                                                                       | 章   | API 費用 |
|-----------------------|------------------------------------------------------------------------------------|------|----------|
| `lib/acp.ts`          | 共通部品。`sbx exec -i` の起動、ACP クライアント、ログ、プロセスの確認             | -    | -        |
| `lib/fake-agent.ts`   | `fs-deny.ts` 用の偽エージェント（ホスト内で動く）                                  | -    | -        |
| `fs-deny.ts`          | クライアントが `fs/*` と `terminal/*` を提供せず、呼ばれたらエラーを返すか         | 3 章 | なし     |
| `probe.ts`            | `initialize` と `session/new` の応答（capability、モード、設定項目）と起動時間     | 2 章 | なし     |
