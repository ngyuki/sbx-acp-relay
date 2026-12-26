# 実装計画

[design.md](design.md) を実装する順番と、段階ごとの完了の条件です。段階 4 の API の利用も含めて承認済みです。段階 1〜6 の実装は済み、残りは段階 6 の対話モードの Claude Code での確認です（Codex は確認済み）。

## 最初の版の範囲

- 入れるもの：Claude Code から Claude Code、Codex から Codex の 2 つの組み合わせ、`start` `send` `wait` `cancel` `status` `stop` `watch`、メインエージェント向けのスキル、1 ファイルのバンドル
- 入れないもの：design.md の「今後の課題」

## 段階

### 1. 要件と土台

- `notes/requirements.md` を、PoC の要件から本実装の要件に書き直す
    - relay の機能要件と運用上の要件を引き継ぎ、対象に Codex（メインエージェントとサブエージェントの両方）を加える
    - セキュリティ上の制約は、今のものと relay のものを合わせる
- `AGENTS.md` を作る（最初に読むもの、守ること、変更したときの確認）
- `src/paths.ts`、`src/agents.ts`、`src/sandbox.ts` を作る

完了の条件：サンドボックス名の決め方と名前の検証のテストが通る

### 2. セッションの管理

- `src/acp-connection.ts` と `src/session.ts` を作る
- `tests/fake-agent.ts` と偽の `sbx` を作り、サンドボックスと API を使わずに動かせるようにする

完了の条件：偽のエージェントで、次のテストが通る

- 複数ターン、待ち行列、`client_message_id` の重複
- 中断、待ち行列の取り消し、待ち時間切れ
- 最終応答の組み立て（途中の文を除く、ツールのあとに文が無い）
- `fs/*` と `terminal/*` の拒否、許可の問い合わせの拒否と記録
- アダプターの異常終了、未ログインのエラー、`previous_turn_lost`
- 所有者の排他

### 3. MCP サーバー

- `src/server.ts` と `src/main.ts` を作り、`.mcp.json` を PoC から差し替える（`--agent claude` と `SBX_ACP_RELAY_SANDBOX`）
- Codex 用に `.codex/config.toml` を作る（`--agent codex` と `SBX_ACP_RELAY_SANDBOX`）
- `tests/startup.ts` を作る（ツールの一覧、`status`、偽のエージェントでの一連の操作）
- `experiments/mcp-poc/` は検証の記録として残す

完了の条件：MCP クライアントから、偽のエージェントで全ツールを呼べる

### 4. 本物のサンドボックスでの確認

- `tests/smoke.ts` を作り、Claude（`sonnet`）と Codex（既定のモデル）で実行する
- 次の、まだ確かめていないことを実測し、verification.md に章を足す
    - ホストの Codex から MCP ツールを呼ぶ。承認の要否、呼び出しの制限時間、引き継がれる環境変数、作業ディレクトリ
    - MCP サーバーを SIGKILL したあとに、プロセスが残らず、`resume_last` で再開できる
    - 古いプロセスが残っている間に、同じセッションを再開できる
    - `cwd` にサブディレクトリを指定する

完了の条件：両方のエージェントで `smoke.ts` が通り、Claude Code から Claude Code、Codex から Codex の操作ができ、プロセスが残らない

必要なもの：API の利用（1 回の実行で、サブエージェントごとに 6 ターン前後の短いやり取り。ホストの Claude Code と Codex からの確認では、メインエージェントの分も）。サンドボックスは作成済み

### 5. watch

- `src/watch.ts` を作る。Codex のツールの出力は `_meta` にあるので、そこからも読む（11 章）

完了の条件：両方のエージェントで、指示、応答、ツールの実行と結果がペインに表示される

### 6. 使い方と配布

- `skills/sbx-acp-relay/SKILL.md`（Claude Code と Codex の両方で使う内容にする）、`README.md`、`README_jp.md` を作る
- `npm run bundle` で 1 ファイルにまとめ、`tests/startup.ts` をバンドルでも通す
- `notes/handoff.md` を消す

完了の条件：対話モードの Claude Code と Codex で、スキルに沿ってサブエージェントを使える

GitHub への公開、CI、リリースはこの計画に含めない。公開するときに、ユーザーに確認して決める。

## ユーザーに頼むこと

| いつ         | 内容                                                                                       |
|--------------|--------------------------------------------------------------------------------------------|
| 始める前     | この計画と、段階 4 の API の利用の承認                                                     |
| 段階 6       | Claude Code と Codex を起動し直し、対話モードで試す                                        |
