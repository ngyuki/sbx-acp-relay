// プロセスを止めて起動し直し、session/load と session/resume で会話を再開できるかを確かめる。
// API の利用料がかかる。
//
// usage: node experiments/load.ts

import * as acp from "@agentclientprotocol/sdk";
import {
    SbxAcp, WORKSPACE, agentProcs, hostSbxExecProcs, now, sandboxPs, sanitize, sleep, summarizeUpdates,
} from "./lib/acp.ts";

async function stop(c: SbxAcp): Promise<void> {
    c.closeInput();
    console.log("exit:", JSON.stringify(await c.waitExit(30000)));
}

// 1. 合言葉を覚えさせて止める
const a = SbxAcp.start({ label: "load-a", quiet: true });
await a.initialize();
const s = await a.newSession();
await a.setModel(s.sessionId);
const r1 = await a.prompt(s.sessionId, "合言葉は「みかん-7342」です。覚えておいてください。「了解」とだけ答えてください。");
console.log("A:", r1.response.stopReason, sanitize(r1.text));
const sessionId = s.sessionId;
await stop(a);

// 2. session/load（履歴のリプレイが届くはず）
const b = SbxAcp.start({ label: "load-b", quiet: true });
await b.initialize();
const list = await b.agent.request(acp.methods.agent.session.list, { cwd: WORKSPACE });
console.log("session/list contains:", JSON.stringify(list.sessions.some((x) => x.sessionId === sessionId)), "count:", list.sessions.length);
let t = now();
const lr = await b.agent.request(acp.methods.agent.session.load, { sessionId, cwd: WORKSPACE, mcpServers: [] });
console.log(`session/load: ${(now() - t).toFixed(0)}ms, response keys: ${JSON.stringify(Object.keys(lr ?? {}))}`);
const replay = b.takeReplay().filter((n) => n.sessionId === sessionId);
console.log("replayed updates:", JSON.stringify(summarizeUpdates(replay.map((n) => n.update))));
for (const n of replay) {
    const u = n.update as any;
    if ((u.sessionUpdate === "user_message_chunk" || u.sessionUpdate === "agent_message_chunk") && u.content?.type === "text") {
        console.log(`  ${u.sessionUpdate}: ${sanitize(u.content.text).slice(0, 80)}`);
    }
}
await b.setModel(sessionId);
const r2 = await b.prompt(sessionId, "合言葉を答えてください。合言葉だけを答えてください。");
console.log("B (load):", r2.response.stopReason, sanitize(r2.text));
await stop(b);

// 3. session/resume（リプレイなしで再開するはず）
const c = SbxAcp.start({ label: "load-c", quiet: true });
await c.initialize();
t = now();
const rr = await c.agent.request(acp.methods.agent.session.resume, { sessionId, cwd: WORKSPACE, mcpServers: [] });
console.log(`session/resume: ${(now() - t).toFixed(0)}ms, response keys: ${JSON.stringify(Object.keys(rr ?? {}))}`);
console.log("replayed updates:", JSON.stringify(summarizeUpdates(c.takeReplay().filter((n) => n.sessionId === sessionId).map((n) => n.update))));
await c.setModel(sessionId);
const r3 = await c.prompt(sessionId, "これまでに私が送ったメッセージは何通ですか？合言葉と一緒に一文で答えてください。");
console.log("C (resume):", r3.response.stopReason, sanitize(r3.text));
await stop(c);

await sleep(2000);
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
process.exit(0);
