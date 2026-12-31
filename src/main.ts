#!/usr/bin/env node
// sbx-acp-relay の入口
//
// watch は MCP サーバーが tmux のペインで起動する。1 ファイルにバンドルしても動くよう、同じ入口のサブコマンドにしている
import { parseArgs } from "node:util";
import { CONFIG_OPTIONS, CONFIG_USAGE, readConfig, type Config } from "./config.ts";
import { readVersion } from "./version.ts";

const USAGE = [
    "usage: sbx-acp-relay --agent AGENT [options]   run as a stdio MCP server",
    "       sbx-acp-relay watch EVENTS_FILE         show the activity of a sub agent",
    "       sbx-acp-relay --version                 print the version",
    "",
    "options (those with a name in brackets can also be set with that environment variable):",
    CONFIG_USAGE,
    "  --no-skills               do not serve the skill for the main agent over MCP",
    "",
].join("\n");

function usageError(message: string): never {
    process.stderr.write(`${message}\n${USAGE}`);
    process.exit(2);
}

type Command = { version: true } | { watch: string } | { config: Config; skills: boolean };

function readCommand(): Command {
    try {
        const { values, positionals } = parseArgs({
            options: { ...CONFIG_OPTIONS, "no-skills": { type: "boolean" }, version: { type: "boolean" } },
            allowPositionals: true,
        });
        const { "no-skills": noSkills, version, ...config } = values;
        if (version) return { version: true };
        if (positionals[0] === "watch") {
            if (positionals.length !== 2) throw new Error("watch needs EVENTS_FILE");
            return { watch: positionals[1] };
        }
        if (positionals.length) throw new Error(`unknown command: ${positionals[0]}`);
        return { config: readConfig(config), skills: !noSkills };
    } catch (e: any) {
        return usageError(e.message);
    }
}

const command = readCommand();
if ("version" in command) {
    console.log(readVersion());
} else if ("watch" in command) {
    const { runWatch } = await import("./watch.ts");
    await runWatch(command.watch).catch((e) => usageError(e.message));
} else {
    const { runServer } = await import("./server.ts");
    await runServer(command.config, { skills: command.skills });
}
