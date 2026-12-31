// 本物のサンドボックスで、MCP サーバーの一連の操作を確かめる。API の利用料がかかる（1 回につき 5 ターン）
//
// usage: node tests/smoke.ts claude|codex
//
// サンドボックスは SBX_ACP_RELAY_SANDBOX で変えられる（既定は sbx-acp-relay-<agent>）
// 作業ディレクトリを置くワークスペースは SMOKE_WORKSPACE で変えられる（既定はこのリポジトリの workspace/）
// clone モードのサンドボックスでは、smoke-<agent>/ をコミットしてある clone 元のパスを渡す
import { execFileSync } from "node:child_process";
import { mkdirSync, rmdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const agent = process.argv[2];
if (agent !== "claude" && agent !== "codex") {
    console.error("usage: node tests/smoke.ts claude|codex");
    process.exit(2);
}
const sandbox = process.env.SBX_ACP_RELAY_SANDBOX || `sbx-acp-relay-${agent}`;
// 費用を抑えるため、Claude では sonnet を使う。Codex は既定のモデルのまま
const model = process.env.SBX_ACP_RELAY_MODEL || (agent === "claude" ? "sonnet" : "");
const workspace = process.env.SMOKE_WORKSPACE || fileURLToPath(new URL("../workspace", import.meta.url));
const cwd = `${workspace}/smoke-${agent}`;

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = ""): void {
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"} ${label} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

// サンドボックス内の、アダプター、エージェント本体、テストで動かす sleep のプロセス
function sandboxProcs(): string[] {
    const ps = execFileSync("sbx", ["exec", "--no-progress", sandbox, "ps", "-eo", "pid,ppid,etime,args"], { encoding: "utf8" });
    return ps.split("\n").filter((l) => /-agent-acp|codex-acp|\/claude --output|app-server|sleep 60/.test(l)).map((l) => l.trim().slice(0, 90));
}

async function connect() {
    // 確認のたびに watch のペインが開かないようにする
    const { TMUX: _tmux, ...env } = process.env as Record<string, string>;
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../src/main.ts", import.meta.url)), "--agent", agent],
        env: { ...env, SBX_ACP_RELAY_SANDBOX: sandbox, SBX_ACP_RELAY_MODEL: model },
        stderr: "inherit",
    });
    const client = new Client({ name: "smoke", version: "0.0.0" });
    await client.connect(transport);
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
        const t0 = Date.now();
        const r: any = await client.callTool({ name, arguments: { name: "smoke", ...args } }, undefined, { timeout: 200_000 });
        console.log(`  ${name}: ${Date.now() - t0}ms`);
        if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
        return JSON.parse(r.content[0].text);
    };
    return { pid: transport.pid!, client, call };
}

const SLEEP = "シェルで `sleep 60 && echo done` をフォアグラウンドで実行し、終わったら報告してください。バックグラウンドでは実行しないでください。";
const RECALL = "合言葉は何でしたか？ツールは使わず、合言葉だけ答えてください。";

mkdirSync(cwd, { recursive: true });
check("no leftover before start", sandboxProcs().length === 0, sandboxProcs());

let s = await connect();
const started = await s.call("start", { cwd });
check("started in cwd", started.cwd === cwd, { model: started.model, cwd: started.cwd });

const t1 = await s.call("send", { message: "合言葉は「青い灯台 42」です。覚えてください。まず「確認します」と一文書いてから、シェルで `pwd` を実行し、最後にその出力のパスだけを答えてください。", wait_seconds: 90 });
check("final answer only", t1.stop_reason === "end_turn" && t1.untrusted_sub_agent_output.includes(cwd) && !t1.untrusted_sub_agent_output.includes("確認します"), t1);

const t2 = await s.call("send", { message: SLEEP, wait_seconds: 8 });
check("running after wait_seconds", t2.status === "running" && sandboxProcs().some((l) => l.includes("sleep 60")));
const c = await s.call("cancel");
check("cancelled", c.turn?.stop_reason === "cancelled" && !sandboxProcs().some((l) => l.includes("sleep 60")));

await s.call("stop");
console.log("  right after stop:", JSON.stringify(sandboxProcs()));
const resumed = await s.call("start", { resume_last: true });
check("resumed right after stop", resumed.session_id === started.session_id && resumed.cwd === cwd && !resumed.previous_turn_lost);
const t3 = await s.call("send", { message: RECALL });
check("context kept after resume", t3.untrusted_sub_agent_output.includes("42"), t3.untrusted_sub_agent_output);

await s.call("send", { message: SLEEP, wait_seconds: 8 });
process.kill(s.pid, "SIGKILL");
s = await connect();
const recovered = await s.call("start", { resume_last: true });
check("lost turn is reported after SIGKILL", recovered.session_id === started.session_id && recovered.previous_turn_lost === true);
const t5 = await s.call("send", { message: RECALL });
check("context kept after SIGKILL", t5.untrusted_sub_agent_output.includes("42"), t5.untrusted_sub_agent_output);

await s.client.close();
let left: string[] = [];
for (let i = 0; i < 10; i++) {
    left = sandboxProcs();
    if (left.length === 0) break;
    await new Promise((r) => setTimeout(r, 1000));
}
check("no leftover", left.length === 0, left);
// SMOKE_WORKSPACE のディレクトリは、用意されたものなので消さない
if (!process.env.SMOKE_WORKSPACE) rmdirSync(cwd);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
