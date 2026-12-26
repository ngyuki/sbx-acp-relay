// session/request_permission がホストに届き、拒否と許可を返せるかを確かめる。
// sbx の既定の bypassPermissions では問い合わせが来ないので、モードを default に切り替える。
// API の利用料がかかる。
//
// usage: node experiments/permission.ts

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { PROFILE, SbxAcp, WORKSPACE, agentProcs, hostSbxExecProcs, sandboxPs, sanitize, sleep } from "./lib/acp.ts";

const denyFile = join(WORKSPACE, "perm-deny.txt");
const allowFile = join(WORKSPACE, "perm-allow.txt");
rmSync(denyFile, { force: true });
rmSync(allowFile, { force: true });

let decide: "reject" | "allow" = "reject";
const asked: acp.RequestPermissionRequest[] = [];

const c = SbxAcp.start({
    label: "permission",
    onPermission: async (req) => {
        asked.push(req);
        const kind = decide === "reject" ? "reject_once" : "allow_once";
        const opt = req.options.find((o) => o.kind === kind);
        console.log(`permission asked: ${sanitize(req.toolCall.title ?? "")} kind=${req.toolCall.kind} -> ${opt?.optionId}`);
        console.log("options:", JSON.stringify(req.options.map((o) => ({ id: o.optionId, kind: o.kind, name: o.name }))));
        return opt ? { outcome: { outcome: "selected", optionId: opt.optionId } } : { outcome: { outcome: "cancelled" } };
    },
});
await c.initialize();
const s = await c.newSession();
await c.setModel(s.sessionId);
const m = await c.agent.request(acp.methods.agent.session.setMode, { sessionId: s.sessionId, modeId: PROFILE.askMode });
console.log(`set_mode ${PROFILE.askMode}:`, JSON.stringify(m));

decide = "reject";
const r1 = await c.prompt(s.sessionId, `ファイルを編集するツールで ${denyFile} に "hello" と書いてください。拒否されたら、再試行せずにそのことを報告してください。`);
console.log("turn 1:", r1.response.stopReason, sanitize(r1.text).slice(0, 300));
console.log("deny file exists:", existsSync(denyFile));

decide = "allow";
const r2 = await c.prompt(s.sessionId, `ファイルを編集するツールで ${allowFile} に "hello" と書いてください。`);
console.log("turn 2:", r2.response.stopReason, sanitize(r2.text).slice(0, 300));
console.log("allow file exists:", existsSync(allowFile));

console.log("permission requests:", asked.length, "inbound:", JSON.stringify(c.inboundRequests));
console.log("toolCall of first request:", JSON.stringify(asked[0]?.toolCall).slice(0, 500));

c.closeInput();
console.log("exit:", JSON.stringify(await c.waitExit(30000)));
await sleep(2000);
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
console.log("log:", c.logFile);
rmSync(allowFile, { force: true });
process.exit(0);
