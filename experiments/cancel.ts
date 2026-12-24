// 実行中のターン（Bash で sleep 60）を session/cancel で止められるか、止めた後も続けられるかを確かめる。
// API の利用料がかかる。
//
// usage: node experiments/cancel.ts

import {
    SbxAcp, agentProcs, hostSbxExecProcs, now, sandboxPs, sanitize, sleep, summarizeUpdates,
} from "./lib/acp.ts";

const c = SbxAcp.start({ label: "cancel" });
await c.initialize();
const s = await c.newSession();
await c.setModel(s.sessionId);

let sawTool = false;
const t0 = now();
const p = c.prompt(s.sessionId, "Bash で `sleep 60 && echo done` をフォアグラウンドで実行し、終わったら結果を報告してください。バックグラウンド実行はしないでください。", (u) => {
    if (u.sessionUpdate === "tool_call" && !sawTool) {
        sawTool = true;
        console.log(`tool_call at ${(now() - t0).toFixed(0)}ms: ${u.title}`);
    }
});

while (!sawTool && now() - t0 < 60000) await sleep(200);
await sleep(3000);
const before = agentProcs(sandboxPs()).filter((l) => /sleep 60/.test(l));
console.log("sleep before cancel:\n" + before.join("\n"));

const tc = now();
await c.cancel(s.sessionId);
const r = await p;
console.log(`stopReason: ${r.response.stopReason} (${(now() - tc).toFixed(0)}ms after cancel)`);
console.log("updates:", JSON.stringify(summarizeUpdates(r.updates)));
const last = r.updates.filter((u) => u.sessionUpdate === "tool_call_update").at(-1) as any;
console.log("last tool_call_update status:", last?.status);

await sleep(1000);
const after = agentProcs(sandboxPs()).filter((l) => /sleep 60/.test(l));
console.log("sleep after cancel:", after.length ? "\n" + after.join("\n") : "(none)");

const r2 = await c.prompt(s.sessionId, "直前のコマンドはどうなりましたか？一文で答えてください。");
console.log("next turn:", r2.response.stopReason, sanitize(r2.text));

c.closeInput();
console.log("exit:", JSON.stringify(await c.waitExit(30000)));
await sleep(2000);
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
console.log("log:", c.logFile);
process.exit(0);
