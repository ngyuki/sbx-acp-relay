// initialize と session/new だけを行い、エージェントの capability、モード、設定項目、起動時間を記録する。
// プロンプトは送らないので API の利用料はかからない。
//
// usage: node experiments/probe.ts   （SBX_SANDBOX でサンドボックス名を変えられる。既定は sbx-claude-acp）

import { spawnSync } from "node:child_process";
import {
    CLIENT_CAPABILITIES, SbxAcp, agentProcs, hostSbxExecProcs, now, sandboxName, sandboxPs, sleep,
} from "./lib/acp.ts";

const sandbox = sandboxName();

function sh(cmd: string): string {
    const r = spawnSync("sbx", ["exec", "--no-progress", sandbox, "sh", "-c", cmd], { encoding: "utf8" });
    return ((r.stdout || "") + (r.stderr || "")).trim();
}

console.log("== versions");
console.log("claude:", sh("claude --version"));
console.log("adapter:", sh("grep '\"version\"' /opt/claude-agent-acp/lib/node_modules/@agentclientprotocol/claude-agent-acp/package.json"));
console.log("node:", sh("node --version"));
console.log("claude-agent-acp:", sh("ls -l $(command -v claude-agent-acp)"));

console.log("\n== v1: initialize + session/new");
const t0 = now();
const c = SbxAcp.start({ label: "probe-v1" });
const init = await c.initialize(1);
const tInit = now() - t0;
console.log("clientCapabilities (sent):", JSON.stringify(CLIENT_CAPABILITIES));
console.log("protocolVersion:", init.protocolVersion);
console.log("agentInfo:", JSON.stringify(init.agentInfo));
console.log("agentCapabilities:", JSON.stringify(init.agentCapabilities, null, 2));
console.log("authMethods (ids):", JSON.stringify((init.authMethods ?? []).map((a: any) => a.id)));
console.log("_meta keys:", JSON.stringify(Object.keys((init as any)._meta ?? {})));

const t1 = now();
const sess = await c.newSession();
const tNew = now() - t1;
console.log("sessionId:", sess.sessionId);
console.log("modes:", JSON.stringify(sess.modes, null, 2));
console.log("configOptions:", JSON.stringify((sess as any).configOptions?.map((o: any) => ({
    id: o.id, current: o.currentValue, options: o.options?.map((x: any) => x.value ?? x.id),
})), null, 2));
console.log(`timing: initialize ${tInit.toFixed(0)}ms (incl. sbx exec), session/new ${tNew.toFixed(0)}ms`);

console.log("\n-- sandbox processes while connected");
console.log(agentProcs(sandboxPs()).join("\n"));

const tClose = now();
c.closeInput();
const ex = await c.waitExit(30000);
console.log(`\nexit after stdin close: ${JSON.stringify(ex)} in ${(now() - tClose).toFixed(0)}ms`);
console.log("inbound requests:", JSON.stringify(c.inboundRequests));
console.log("log:", c.logFile);

console.log("\n== v2: initialize only");
const c2 = SbxAcp.start({ label: "probe-v2", quiet: true });
try {
    const init2 = await c2.initialize(2);
    console.log("protocolVersion (asked 2):", init2.protocolVersion);
} catch (e: any) {
    console.log("initialize v2 error:", e?.code, e?.message);
}
c2.closeInput();
console.log("v2 exit:", JSON.stringify(await c2.waitExit(30000)));

await sleep(2000);
console.log("\n== leftovers");
console.log("host sbx exec:", JSON.stringify(hostSbxExecProcs()));
console.log("sandbox:\n" + agentProcs(sandboxPs()).join("\n"));
process.exit(0);
