// 対象のサンドボックス名を決める。サンドボックスと作業ディレクトリが使えるかを確かめる
//
// 1. 設定（--sandbox か環境変数 SBX_ACP_RELAY_SANDBOX）
// 2. sbxenv.yaml の name
// 3. sbx が導出する名前 <agent>-<ディレクトリ名>（sbxenv.yaml に name が無いとき）
//
// sbxenv.yaml は CLAUDE_PROJECT_DIR、無ければカレントディレクトリから、親にさかのぼって探す
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { assertSandboxName, sanitize } from "./paths.ts";

export interface ResolvedSandbox {
    name: string;
    // どこから決めたか（ログと status の表示用）
    source: string;
}

// sbxenv.yaml の最上位のキーだけを読む。YAML の全体は解釈しない
function topLevelValue(yaml: string, key: string): string | undefined {
    const m = yaml.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*(?:#.*)?$`, "m"));
    if (!m || m[1] === "") return undefined;
    return m[1].replace(/^(["'])(.*)\1$/, "$2");
}

// sbx env create が name の無いときに導出する名前に合わせる（sbx-claude-relay での sbx v0.56.0 の実測）
// 小文字にし、英数字と . - 以外を - に置き換え、先頭と末尾の . - を取り除く
export function deriveSandboxName(agent: string, dir: string): string | undefined {
    const base = basename(dir).toLowerCase().replace(/[^a-z0-9.-]/g, "-").replace(/^[.-]+|[.-]+$/g, "");
    return base === "" ? undefined : `${agent}-${base}`;
}

function findUpwards(file: string, from: string): string | undefined {
    for (let dir = resolve(from); ; dir = dirname(dir)) {
        const path = join(dir, file);
        if (existsSync(path)) return path;
        if (dirname(dir) === dir) return undefined;
    }
}

export function resolveSandbox(configured: string | undefined, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): ResolvedSandbox {
    const hint = "set SBX_ACP_RELAY_SANDBOX or --sandbox";
    if (configured) {
        assertSandboxName(configured);
        return { name: configured, source: "configured" };
    }
    const from = env.CLAUDE_PROJECT_DIR || cwd;
    const file = findUpwards("sbxenv.yaml", from);
    if (!file) throw new Error(`sbxenv.yaml was not found in ${from} or its parents; ${hint}`);
    const yaml = readFileSync(file, "utf8");
    const name = topLevelValue(yaml, "name");
    if (name !== undefined) {
        if (name.includes("${{")) throw new Error(`cannot resolve the sandbox name from ${file} (name uses an expression); ${hint}`);
        assertSandboxName(name);
        return { name, source: file };
    }
    const agent = topLevelValue(yaml, "agent");
    const derived = agent && deriveSandboxName(agent, dirname(file));
    if (!derived) throw new Error(`cannot derive a sandbox name from ${file}; ${hint}`);
    assertSandboxName(derived);
    return { name: derived, source: `derived from ${file}` };
}

// サンドボックスの中の作業ディレクトリの絶対パスを返す。cwd を省くとワークスペースになる
// サンドボックスが無い、cwd が無い、といった失敗を、アダプターを起動する前に見つける
export function probeWorkdir(sandbox: string, cwd: string | undefined, timeoutMs = 60_000): Promise<string> {
    assertSandboxName(sandbox);
    const workdir = cwd ? ["-w", cwd] : [];
    return new Promise((resolve, reject) => {
        execFile("sbx", ["exec", "--no-progress", ...workdir, sandbox, "pwd"], { timeout: timeoutMs }, (err, stdout, stderr) => {
            const path = stdout.split("\n").map((l) => l.trim()).findLast((l) => l.startsWith("/"));
            if (!err && path) return resolve(path);
            const detail = sanitize(String(stderr || err?.message || "no output")).trim();
            const what = cwd ? `cannot use cwd "${cwd}" in sandbox "${sandbox}" (only the workspace is mounted from the host)` : `cannot use sandbox "${sandbox}"`;
            reject(new Error(`${what}: ${detail}`));
        });
    });
}
