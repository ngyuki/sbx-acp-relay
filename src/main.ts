#!/usr/bin/env node
// sbx-acp-relay の入口
//
// watch は MCP サーバーが tmux のペインで起動する。1 ファイルにバンドルしても動くよう、同じ入口のサブコマンドにしている
import { parseArgs } from "node:util";
import { CONFIG_OPTIONS, CONFIG_USAGE, readConfig, type Config } from "./config.ts";

const USAGE = [
    "usage: sbx-acp-relay --agent AGENT [options]   run as a stdio MCP server",
    "       sbx-acp-relay watch EVENTS_FILE         show the activity of a sub agent",
    "",
    "options (each can also be set with the environment variable in brackets):",
    CONFIG_USAGE,
    "",
].join("\n");

function usageError(message: string): never {
    process.stderr.write(`${message}\n${USAGE}`);
    process.exit(2);
}

type Command = { watch: string } | { config: Config };

function readCommand(): Command {
    try {
        const { values, positionals } = parseArgs({ options: CONFIG_OPTIONS, allowPositionals: true });
        if (positionals[0] === "watch") {
            if (positionals.length !== 2) throw new Error("watch needs EVENTS_FILE");
            return { watch: positionals[1] };
        }
        if (positionals.length) throw new Error(`unknown command: ${positionals[0]}`);
        return { config: readConfig(values) };
    } catch (e: any) {
        return usageError(e.message);
    }
}

const command = readCommand();
if ("watch" in command) {
    const { runWatch } = await import("./watch.ts");
    await runWatch(command.watch).catch((e) => usageError(e.message));
} else {
    const { runServer } = await import("./server.ts");
    await runServer(command.config);
}
