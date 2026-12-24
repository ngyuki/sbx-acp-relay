// 起動と 1 ターンにかかる時間を測る。sbx-claude-relay の experiments/bench.ts（6 章）と同じ質問を使う。
// API の利用料がかかる。
//
// usage: node experiments/bench.ts [turns]

import { SbxAcp, agentProcs, hostSbxExecProcs, now, sandboxPs, sanitize, sleep } from "./lib/acp.ts";

const turns = Number(process.argv[2] ?? "5");
const prompt = (i: number) =>
    i === 0
        ? "これからいくつか質問します。ツールは使わず、数字だけで回答してください。最初の質問: 100 に 1 を足すと？"
        : `直前の回答に 1 を足すと？`;

const t0 = now();
const c = SbxAcp.start({ label: "bench", quiet: true });
await c.initialize();
const tInit = now() - t0;
let t = now();
const s = await c.newSession();
const tNew = now() - t;
t = now();
await c.setModel(s.sessionId);
const tModel = now() - t;
console.log(`startup: initialize ${tInit.toFixed(0)}ms (incl. sbx exec), session/new ${tNew.toFixed(0)}ms, set model ${tModel.toFixed(0)}ms, total ${(now() - t0).toFixed(0)}ms`);

console.log("| turn | answer | wall ms | ttft ms | cache_read | cache_create |");
console.log("|------|--------|---------|---------|------------|--------------|");
for (let i = 0; i < turns; i++) {
    const r = await c.prompt(s.sessionId, prompt(i));
    const u = (r.response as any).usage ?? {};
    console.log(`| ${i + 1} | ${sanitize(r.text).trim()} | ${r.wallMs.toFixed(0)} | ${r.ttftMs?.toFixed(0) ?? "-"} | ${u.cachedReadTokens ?? "-"} | ${u.cachedWriteTokens ?? "-"} |`);
}

c.closeInput();
console.log("exit:", JSON.stringify(await c.waitExit(30000)));
await sleep(5000);
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
process.exit(0);
