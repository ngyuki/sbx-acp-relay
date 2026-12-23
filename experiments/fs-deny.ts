// クライアントが fs/* と terminal/* を提供しないこと（呼ばれたらエラーを返すこと）を確かめる。
// lib/acp.ts のクライアントを、ホスト内の偽エージェント（lib/fake-agent.ts）につなぐ。サンドボックスも API も使わない。
//
// usage: node experiments/fs-deny.ts

import { join } from "node:path";
import { REPO_ROOT, SbxAcp } from "./lib/acp.ts";

const c = SbxAcp.start({
    label: "fs-deny",
    command: [process.execPath, join(REPO_ROOT, "experiments/lib/fake-agent.ts")],
});
await c.initialize();
const s = await c.newSession();
const r = await c.prompt(s.sessionId, "call fs and terminal");
const results = JSON.parse(r.text);
console.log(JSON.stringify({ stopReason: r.response.stopReason, results, inboundRequests: c.inboundRequests }, null, 2));

let ok = true;
for (const m of ["fs/read_text_file", "fs/write_text_file", "terminal/create"]) {
    if (results[m]?.error?.code !== -32601) {
        console.error(`FAIL: ${m} did not return method not found`);
        ok = false;
    }
}
c.closeInput();
await c.waitExit(5000);
console.log(ok ? "OK: fs/* and terminal/* are rejected" : "NG");
console.log(`log: ${c.logFile}`);
process.exit(ok ? 0 : 1);
