// 偽の sbx を PATH の先頭に置き、作業ファイルの場所を一時ディレクトリに変える
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface FakeSbx {
    dir: string;
    env: Record<string, string>;
    // 偽の sbx が呼ばれたときの引数の一覧
    calls: () => string[];
    cleanup: () => void;
}

// exec の引数を読み、pwd なら作業ディレクトリを返し、アダプターなら偽のエージェントを起動する
// 本物と同じく、存在しない作業ディレクトリでは終了コード 127 で終わる
const SCRIPT = `#!/bin/sh
echo "$*" >> "$FAKE_AGENT_DIR/calls"
[ "$1" = exec ] || exit 1
shift
dir="$FAKE_AGENT_DIR"
while :; do
    case "$1" in
        -i|--no-progress) shift ;;
        -w) dir="$2"; shift 2 ;;
        *) break ;;
    esac
done
[ "$1" = no-such-sandbox ] && { echo "sandbox not found" >&2; exit 1; }
[ -d "$dir" ] || { echo "chdir to $dir: No such file or directory" >&2; exit 127; }
cd "$dir" || exit 127
case "$2" in
    pwd) pwd ;;
    claude-agent-acp|codex-acp) exec "$FAKE_NODE" "$FAKE_AGENT" ;;
    *) exit 127 ;;
esac
`;

export function fakeSbx(): FakeSbx {
    const dir = mkdtempSync(join(tmpdir(), "sbx-acp-relay-test-"));
    writeFileSync(join(dir, "sbx"), SCRIPT, { mode: 0o755 });
    return {
        dir,
        env: {
            PATH: `${dir}:${process.env.PATH}`,
            XDG_RUNTIME_DIR: dir,
            FAKE_AGENT_DIR: dir,
            FAKE_NODE: process.execPath,
            FAKE_AGENT: fileURLToPath(new URL("./fake-agent.ts", import.meta.url)),
        },
        calls: () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n"),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
}
