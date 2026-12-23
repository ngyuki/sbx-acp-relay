// fs-deny.ts 用の偽エージェント（ホスト内で動く。サンドボックスも API も使わない）。
// プロンプトを受けると、クライアントに fs/* と terminal/* を呼び、その結果をテキストで返す。

import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

let clientCaps: unknown = null;

const calls: Array<[string, unknown]> = [
    [acp.methods.client.fs.readTextFile, { sessionId: "s1", path: "/etc/hostname" }],
    [acp.methods.client.fs.writeTextFile, { sessionId: "s1", path: "/tmp/sbx-claude-acp-fake", content: "x" }],
    [acp.methods.client.terminal.create, { sessionId: "s1", command: "id" }],
];

const stream = acp.ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);

const conn = acp.agent({ name: "fake-agent" })
    .onRequest(acp.methods.agent.initialize, (ctx) => {
        clientCaps = ctx.params.clientCapabilities;
        return { protocolVersion: 1, agentCapabilities: {} };
    })
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: "s1" }))
    .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
        const results: Record<string, unknown> = { clientCapabilities: clientCaps };
        for (const [method, params] of calls) {
            try {
                results[method] = { ok: await ctx.client.request(method, params) };
            } catch (e: any) {
                results[method] = { error: { code: e?.code, message: e?.message } };
            }
        }
        await ctx.client.notify(acp.methods.client.session.update, {
            sessionId: "s1",
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(results) } },
        });
        return { stopReason: "end_turn" };
    })
    .connect(stream);

await conn.closed;
