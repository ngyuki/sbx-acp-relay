// テスト用の ACP エージェント。偽の sbx（tests/helpers.ts）から起動する。サンドボックスと API は使わない
//
// プロンプトの先頭の語で動きを変える:
//   echo TEXT    TEXT を返す
//   history      これまでに受け取ったプロンプトの数を返す（セッションはファイルに残し、再開後も続く）
//   tool         途中の文、ツールの実行、最後の文の順に送る
//   toolonly     文を送ってからツールを実行し、最後の文を送らずに終わる
//   slow         session/cancel が来るまで終わらない
//   permission   許可を問い合わせ、選ばれた選択肢を返す
//   host         fs/* と terminal/* を呼び、エラーコードと、受け取った capability と mcpServers の数を返す
//   crash        終了コード 3 で終わる
//   auth         認証エラーを返す
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const dir = process.env.FAKE_AGENT_DIR!;
const methods = acp.methods.agent;
const history = (id: string) => join(dir, `${id}.history`);
let capabilities: unknown;
let mcpServers = -1;
let cancelled: (() => void) | undefined;
let model = "small";

const configOptions = () => [{
    type: "select", id: "model", name: "Model", currentValue: model,
    options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }],
}] as acp.SessionConfigOption[];

const conn = acp.agent({ name: "fake-agent" })
    .onRequest(methods.initialize, (ctx) => {
        capabilities = ctx.params.clientCapabilities;
        return { protocolVersion: 1, agentCapabilities: {} };
    })
    .onRequest(methods.session.new, (ctx) => {
        mcpServers = ctx.params.mcpServers.length;
        return { sessionId: `s-${process.pid}`, configOptions: configOptions() };
    })
    .onRequest(methods.session.resume, (ctx) => {
        mcpServers = ctx.params.mcpServers?.length ?? 0;
        if (!existsSync(history(ctx.params.sessionId))) throw new acp.RequestError(-32002, "Resource not found");
        return { configOptions: configOptions() };
    })
    .onRequest(methods.session.setConfigOption, (ctx) => {
        model = String((ctx.params as any).value);
        return { configOptions: configOptions() };
    })
    .onNotification(methods.session.cancel, () => cancelled?.())
    .onRequest(methods.session.prompt, async (ctx) => {
        const { sessionId } = ctx.params;
        const first = ctx.params.prompt[0];
        const text = first.type === "text" ? first.text : "";
        appendFileSync(history(sessionId), JSON.stringify(text) + "\n");
        const update = (u: acp.SessionUpdate) => ctx.client.notify(acp.methods.client.session.update, { sessionId, update: u });
        const say = (t: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
        const tool = () => update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "run", kind: "execute", status: "pending" });

        switch (text.split(" ")[0]) {
            case "echo":
                await say(text.slice(5));
                break;
            case "history":
                await say(String(readFileSync(history(sessionId), "utf8").trim().split("\n").length));
                break;
            case "tool":
                await say("checking ");
                await say("now");
                await tool();
                await say("the ");
                await say("answer");
                break;
            case "toolonly":
                await say("before");
                await tool();
                break;
            case "slow": {
                const cancel = new Promise<void>((resolve) => (cancelled = resolve));
                await say("started");
                await cancel;
                return { stopReason: "cancelled" };
            }
            case "permission": {
                const r = await ctx.client.request(acp.methods.client.session.requestPermission, {
                    sessionId,
                    toolCall: { toolCallId: "t1", title: "Write \u001b[31ma.txt", kind: "edit" },
                    options: [
                        { optionId: "yes", kind: "allow_once", name: "Yes" },
                        { optionId: "no", kind: "reject_once", name: "No" },
                    ],
                });
                await say(JSON.stringify(r.outcome));
                break;
            }
            case "host": {
                const codes: Record<string, number> = {};
                for (const [method, params] of [
                    ["fs/read_text_file", { sessionId, path: "/etc/hostname" }],
                    ["fs/write_text_file", { sessionId, path: "/tmp/sbx-acp-relay-fake", content: "x" }],
                    ["terminal/create", { sessionId, command: "id" }],
                ] as const) {
                    codes[method] = await ctx.client.request(method, params).then(() => 0, (e) => e.code);
                }
                await say(JSON.stringify({ codes, capabilities, mcpServers }));
                break;
            }
            case "crash":
                process.stderr.write("fake agent crashed\n");
                process.exit(3);
            case "auth":
                throw new acp.RequestError(-32000, "Authentication required");
        }
        return { stopReason: "end_turn" };
    })
    .connect(acp.ndJsonStream(
        Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
        Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ));

await conn.closed;
process.exit(0);
