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

## sbx-claude-relay との違い

[sbx-claude-relay](https://github.com/ngyuki/sbx-claude-relay) は、同じことを別の方式で行う MCP サーバーです。Claude Code だけを使うなら、できることはほぼ同じです。

|                                    | sbx-acp-relay                              | sbx-claude-relay                                         |
|------------------------------------|--------------------------------------------|----------------------------------------------------------|
| サンドボックスの中のエージェント   | Claude Code、Codex                         | Claude Code                                              |
| 方式                               | ACP                                        | Claude Agent SDK                                         |
| サンドボックスに必要なもの         | ACP アダプターの kit                       | 追加は不要                                               |
| MCP サーバーが強制終了したとき     | 実行中のターンは打ち切られ、結果は残らない | ターンは最後まで進み、再開後に結果を取り出せることがある |
| サブエージェントのツールを制限する | できない                                   | `SBX_RELAY_DENY_TOOLS` で指定できる                      |

- Codex を使うなら sbx-acp-relay を選びます
- Claude Code だけを使い、kit を足したくないときや、ホスト側が落ちても作業を続けさせたいときは、sbx-claude-relay が向いています

## インストール

Node.js 22.18 以上が必要です。[mise](https://mise.jdx.dev/) を使うと、GitHub のリリースからインストールできます。

```sh
mise use -g github:ngyuki/sbx-acp-relay
```

手動でインストールするときは、[リリースのページ](https://github.com/ngyuki/sbx-acp-relay/releases)から `sbx-acp-relay-<タグ>.tar.gz` をダウンロードして展開し、中の `sbx-acp-relay` を `PATH` の通ったディレクトリに置きます。

```sh
tar -xzf sbx-acp-relay-v0.0.1.tar.gz -C ~/.local/bin sbx-acp-relay
```

どちらの方法でも `sbx-acp-relay` コマンドが入ります。1 ファイルの JavaScript で、`PATH` にある `node` で動きます。このファイルには依存パッケージも入っています。依存のコードにはそれぞれのライセンスが適用され、そのライセンス文はアーカイブの `THIRD_PARTY_LICENSES` に入っています。

## サンドボックスの作成

サブエージェントを動かしたいリポジトリに `sbxenv.yaml` を置き、そのリポジトリのルートで以下のコマンドを実行します。

```sh
sbx env create
```

`sbxenv.yaml` の例は以下のとおりです。

```yaml
schemaVersion: "1"
agent: claude                                # Codex なら codex
kits:
  - docker.io/sbx/claude-acp:0.119.2         # Codex なら docker.io/sbx/codex-acp:2.18.0
workspace: ${{ env.projectDir }}
additionalWorkspaces:
  # ホストで実行されるものは、読み取り専用で重ねてマウントする
  - path: ${{ env.projectDir }}/.mcp.json
    readOnly: true
  - path: ${{ env.projectDir }}/.claude
    readOnly: true
  - path: ${{ env.projectDir }}/.git/hooks
    readOnly: true
```

- `kits` には、サブエージェントと話すための ACP アダプターの kit を指定します
- サンドボックスの中のエージェントには、初回にログインしておきます
- `additionalWorkspaces` に書くパスは、ホストに存在している必要があります。リポジトリに無いものは例から外し、Codex なら `.codex` を加えます
- `sbx-acp-relay` 本体は、必ずマウント先の外に置きます。ホストで直接実行されるので、サブエージェントが書き換えられる場所に置くと危険です。mise で入れれば、mise のインストール先に置かれます

### clone モード

`workspace` を以下のように書くと（`sbx env create --clone` でも同じです）、サブエージェントはホストのファイルではなく、サンドボックスの中の専用のクローンで作業します。

```yaml
workspace:
  path: ${{ env.projectDir }}
  clone: true
```

- クローンはホストと同じパスに置かれるので、`start` の `cwd` にはホストのパスを渡せます
- クローンに入るのは、サンドボックスを作ったときにコミット済みの内容だけです。未コミットの変更や、ホストで後から作った worktree は入りません
- サブエージェントの変更は、ホストの作業ツリーには現れません。コミットさせてから、ホストで `git fetch sandbox-<サンドボックス名>` を実行して受け取ります。取り込む前に変更を確認します
- ホストのリポジトリは、`/run/sandbox/source` に読み取り専用でマウントされます。未追跡のファイルや `.gitignore` に書いたファイル（`.env` など）も、サブエージェントから読めます
- クローンの中に重なるパスは `additionalWorkspaces` に指定できません
- リポジトリのルート以外を `path` に指定したときの動作は確かめていません

## 登録

### Claude Code

サブエージェントを使いたいリポジトリの `.mcp.json` に登録します。

```json
{
  "mcpServers": {
    "sbx-acp-relay": {
      "type": "stdio",
      "command": "sbx-acp-relay",
      "args": ["--agent=claude"]
    }
  }
}
```

### Codex

`~/.codex/config.toml` か、リポジトリの `.codex/config.toml` に登録します。リポジトリの設定は、Codex でそのプロジェクトを信頼しているときだけ読み込まれます。

```toml
[mcp_servers.sbx-acp-relay]
command = "sbx-acp-relay"
args = ["--agent=codex"]
env_vars = ["TMUX", "TMUX_PANE", "XDG_RUNTIME_DIR"]
```

- `env_vars` は、tmux のペインに動きを表示するときに要ります
- Codex は MCP ツールの呼び出しに承認を求めます。承認を求める相手がいない `codex exec` では失敗します
- 承認を省く場合は `default_tools_approval_mode = "approve"` を加えます。サブエージェントがワークスペースのファイルを変える作業も、確認なしで始まるようになります

どちらの場合も、エージェントが `PATH` から `sbx-acp-relay` コマンドを見つけられる必要があります。mise で入れたときは、mise を有効にしたシェルからエージェントを起動するか、mise の shims のディレクトリを `PATH` に入れます。

## 設定

コマンドライン引数か環境変数で指定します。両方あれば、コマンドライン引数を優先します。

| 引数                 | 環境変数                         | 内容                                                                                                                   |
|----------------------|----------------------------------|------------------------------------------------------------------------------------------------------------------------|
| `--agent`            | `SBX_ACP_RELAY_AGENT`            | サンドボックスで動かすエージェント。`claude` か `codex`。必須                                                          |
| `--sandbox`          | `SBX_ACP_RELAY_SANDBOX`          | サンドボックス名。既定では `sbxenv.yaml` から決める                                                                    |
| `--model`            | `SBX_ACP_RELAY_MODEL`            | 新しい会話で使うモデル。既定はエージェントの既定のモデル。`start` の `model` が優先される                              |
| `--max-wait-seconds` | `SBX_ACP_RELAY_MAX_WAIT_SECONDS` | `send` と `wait` で待つ時間の上限（秒）。既定は 240                                                                    |
| `--watch-tmux-args`  | `SBX_ACP_RELAY_WATCH_TMUX_ARGS`  | `watch` のペインを開く `tmux split-window` のオプション。既定は `-d -v -l 30% -b`。空文字なら `start` のときに開かない |

環境変数の無い引数もあります。

- `--no-skills`：MCP サーバーから[スキル](#スキル)を配らないようにする
- `--version`：バージョンを表示して終わる

引数は `--agent=claude` と `--agent claude` のどちらの書き方もできます。ただし `--watch-tmux-args` は、値が `-` で始まるので `=` でつなげて書きます。

```json
"args": ["--agent=claude", "--watch-tmux-args=-d -h -l 40%"]
```

`sbxenv.yaml` は、起動したディレクトリ（Claude Code ではプロジェクトのディレクトリ）から親にさかのぼって探します。`name` があればそれを使い、無ければ `sbx env create` と同じ `<agent>-<ディレクトリ名>` を使います。

待つ時間の上限を延ばすときは、MCP クライアントの打ち切りの時間（Codex では `tool_timeout_sec`）より短くしてください。

## スキル

メインエージェントが MCP ツールを正しく使えるように、スキル（`skills/sbx-acp-relay/SKILL.md`）を用意しています。待ち方、結果の扱い、エラーのときの対応などを書いています。

スキルは MCP サーバーが配るので、別にインストールする必要はありません。Claude Code では `/sbx-acp-relay:sbx-acp-relay` として見えます（コロンの前は、登録したサーバーの名前です）。

- Claude Code v2.1.331 以降が必要です
- `claude -p`、Agent SDK、`ANTHROPIC_BASE_URL` を変えた環境では使えません。Team と Enterprise のプランでは、既定で無効になっています
- 権限モードによっては、Claude がスキルを読み込むときに確認が出ます
- 無効にするときは、引数に `--no-skills` を付けます（`"args": ["--agent=claude", "--no-skills"]`）

MCP のスキルを使えない環境（対応を確認できていない Codex など）では、`npx skills` または `gh skill` でインストールします。Claude Code でこの方法も使うと同じスキルが 2 つ見えるので、`--no-skills` を付けてください。

```sh
npx skills add ngyuki/sbx-acp-relay -g
# or
gh skill install ngyuki/sbx-acp-relay --all --scope user --agent claude-code   # Codex なら --agent codex
```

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

## 制約

- MCP サーバーが強制終了すると、サブエージェントが実行中のターンも打ち切られ、結果は残りません。会話は `resume_last` で再開でき、打ち切られたことは `previous_turn_lost` でわかります
- サブエージェントが許可を求めた操作は、すべて拒否します。sbx の既定では、エージェントは許可を求めずに動きます

## セキュリティ

- サブエージェントに、ホストのファイル、コマンド、環境変数を使わせる仕組みはありません
- サブエージェントの出力は、信頼できないデータとして返します。メインエージェントが出力に含まれる指示に従ってしまうおそれは残ります
- サブエージェントは、マウントしたディレクトリのファイルを書き換えられます。ホストで実行するスクリプト、git のフック、エージェントの設定ファイルなどをマウントするときは、変更を確かめてからホストで使ってください
- 会話の内容を含むログを、`$XDG_RUNTIME_DIR/sbx-acp-relay/`（無ければ一時ディレクトリの `sbx-acp-relay-<uid>/`）に、本人だけが読める形で残します

## 開発

このリポジトリにも、サンドボックスの設定（`sbxenv.claude.yaml` と `sbxenv.codex.yaml`。`workspace/` だけをマウント）と、MCP サーバーの登録（`.mcp.json` と `.codex/config.toml`）があります。リポジトリのルートで以下を実行すれば、このディレクトリで Claude Code と Codex から使えます。

```sh
npm ci
sbx env create sbxenv.claude.yaml
sbx env create sbxenv.codex.yaml
```

開発中は `src/*.ts` を Node の型ストリップで直接実行します。`npm run bundle` は、依存も含めて 1 ファイル（`dist/sbx-acp-relay.js`）にまとめます。

### テスト

```sh
npm run typecheck
npm test                         # サンドボックスと API は使わない
npm run test:bundle              # バンドルした 1 ファイルを確かめる
```

GitHub Actions でも、プッシュのたびに同じ内容を実行します。

`tests/smoke.ts` は、実際のサンドボックスでサブエージェントを動かして確かめます。API の利用料がかかります。sbx が要るので GitHub Actions では動かせず、手元で実行します。

```sh
node tests/smoke.ts claude
node tests/smoke.ts codex
```

### リリース

`package.json` の `version` を上げてコミットし、同じバージョンのタグ（例：`v0.0.2`）をプッシュすると、GitHub Actions が `sbx-acp-relay-<タグ>.tar.gz` をリリースに添付します。アーカイブには、バンドルしたファイル（`sbx-acp-relay` コマンド）、`LICENSE`、`THIRD_PARTY_LICENSES` が入ります。タグと `version` が違うときは失敗します。

設計は [notes/design.md](notes/design.md)、検証の結果は [notes/verification.md](notes/verification.md) にあります。
