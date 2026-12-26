// MCP サーバーをプロンプトなしで確かめる（API の利用料はかからない）。
// ツールの一覧、start、二重の start、ターンが無いときの wait と cancel、stop を呼ぶ。
//
// usage: node experiments/mcp-poc/smoke.ts

import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./server.ts", import.meta.url))],
}));
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(" "));

async function call(name: string): Promise<void> {
    const r: any = await client.callTool({ name, arguments: {} });
    console.log(`${name}: isError=${Boolean(r.isError)} ${r.content[0].text.replace(/\s+/g, " ")}`);
}
for (const name of ["wait", "cancel", "start", "start", "cancel", "stop", "stop"]) await call(name);
await client.close();
