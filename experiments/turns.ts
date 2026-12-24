// 1 つのセッションに複数のプロンプトを送り、ターンの完了、文脈の維持、session/update の種類を確かめる。
// API の利用料がかかる。
//
// usage: node experiments/turns.ts

import {
    SbxAcp, agentProcs, hostSbxExecProcs, sandboxPs, sanitize, sleep, summarizeUpdates,
} from "./lib/acp.ts";

const turns = [
    "識別子としてランダムな英数字 12 文字を 1 つ考えて記憶してください。その識別子だけを答えてください。",
    "先ほど記憶した識別子を答えてください。識別子だけを答えてください。",
    "その識別子を逆順にしたものを答えてください。変更後の識別子だけを答えてください。",
    "最初の識別子と変更後の識別子を「最初 / 変更後」の形で答えてください。",
    "Bash で `ls -la` を実行して、カレントディレクトリにあるファイル名を答えてください。",
];

function claudePid(): string {
    const l = agentProcs(sandboxPs()).find((x) => /\/claude --output-format/.test(x));
    return l?.trim().split(/\s+/)[0] ?? "?";
}

const c = SbxAcp.start({ label: "turns" });
await c.initialize();
const s = await c.newSession();
console.log("sessionId:", s.sessionId);
console.log("set model:", JSON.stringify((await c.setModel(s.sessionId) as any)?.configOptions?.find((o: any) => o.id === "model")?.currentValue));

const rows: string[] = [];
const kinds = new Set<string>();
for (const [i, text] of turns.entries()) {
    const r = await c.prompt(s.sessionId, text);
    const counts = summarizeUpdates(r.updates);
    Object.keys(counts).forEach((k) => kinds.add(k));
    const pid = claudePid();
    console.log(`\n== turn ${i + 1}`);
    console.log("stopReason:", r.response.stopReason, "usage:", JSON.stringify((r.response as any).usage ?? null));
    console.log("updates:", JSON.stringify(counts));
    console.log("text:", sanitize(r.text).slice(0, 400));
    for (const u of r.updates) {
        if (u.sessionUpdate === "tool_call") {
            console.log("tool_call:", JSON.stringify({ id: u.toolCallId, title: u.title, kind: u.kind, status: u.status }));
        } else if (u.sessionUpdate === "tool_call_update") {
            console.log("tool_call_update:", JSON.stringify({ id: u.toolCallId, status: u.status, content: JSON.stringify(u.content ?? null).slice(0, 200) }));
        }
    }
    rows.push(`| ${i + 1} | ${sanitize(r.text).replace(/\n/g, " ").slice(0, 40)} | ${pid} | ${r.response.stopReason} | ${r.wallMs.toFixed(0)} | ${r.ttftMs?.toFixed(0) ?? "-"} |`);
}

console.log("\n| turn | answer | claude PID | stopReason | wall ms | ttft ms |");
console.log(rows.join("\n"));
console.log("update kinds:", JSON.stringify([...kinds]));
console.log("inbound requests:", JSON.stringify(c.inboundRequests));

c.closeInput();
console.log("exit:", JSON.stringify(await c.waitExit(30000)));
await sleep(2000);
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
console.log("log:", c.logFile);
process.exit(0);
