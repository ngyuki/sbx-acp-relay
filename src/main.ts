#!/usr/bin/env node
// sbx-acp-relay の入口
import { parseArgs } from "node:util";
import { AGENT_IDS, agentProfile, type AgentProfile } from "./agents.ts";

const USAGE = `usage: sbx-acp-relay --agent ${AGENT_IDS.join("|")}\n`;

function usageError(message: string): never {
    process.stderr.write(`${message}\n${USAGE}`);
    process.exit(2);
}

function readAgent(): AgentProfile {
    try {
        const { values } = parseArgs({ options: { agent: { type: "string" } } });
        if (!values.agent) throw new Error("--agent is required");
        return agentProfile(values.agent);
    } catch (e: any) {
        return usageError(e.message);
    }
}

const { runServer } = await import("./server.ts");
await runServer(readAgent());
