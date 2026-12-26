// 設定を、コマンドライン引数、環境変数、既定値の順に決める
//
// 引数で空文字を渡すと、環境変数があっても既定値になる（--watch-tmux-args だけは、空文字に「開かない」の意味がある）
import { AGENT_IDS, agentProfile, type AgentProfile } from "./agents.ts";

// Codex は MCP の呼び出しを既定で 300 秒で打ち切るので、それより短くする
const DEFAULT_MAX_WAIT_SECONDS = 240;
const DEFAULT_WATCH_TMUX_ARGS = "-d -v -l 30% -b";

// node:util の parseArgs に渡す定義
export const CONFIG_OPTIONS = {
    agent: { type: "string" },
    sandbox: { type: "string" },
    model: { type: "string" },
    "max-wait-seconds": { type: "string" },
    "watch-tmux-args": { type: "string" },
} as const;

type OptionName = keyof typeof CONFIG_OPTIONS;

export interface Config {
    agent: AgentProfile;
    // 無ければ sbxenv.yaml から決める
    sandbox: string | undefined;
    // 無ければエージェントの既定のモデル
    model: string | undefined;
    maxWaitSeconds: number;
    // tmux split-window のオプション
    watchTmuxArgs: string[];
    // start のときに watch のペインを開くか
    watchOnStart: boolean;
}

export const CONFIG_USAGE = [
    `  --agent ${AGENT_IDS.join("|")}      agent to run in the sandbox (required) [SBX_ACP_RELAY_AGENT]`,
    "  --sandbox NAME            sandbox name (default: from sbxenv.yaml) [SBX_ACP_RELAY_SANDBOX]",
    "  --model MODEL             model for new sessions (default: the agent's default) [SBX_ACP_RELAY_MODEL]",
    `  --max-wait-seconds N      upper limit of send/wait (default: ${DEFAULT_MAX_WAIT_SECONDS}) [SBX_ACP_RELAY_MAX_WAIT_SECONDS]`,
    `  --watch-tmux-args=ARGS    tmux split-window options (default: "${DEFAULT_WATCH_TMUX_ARGS}", empty: do not open on start) [SBX_ACP_RELAY_WATCH_TMUX_ARGS]`,
].join("\n");

// シェルを通さずに tmux へ渡すので、空白で区切るだけにする
const splitArgs = (s: string) => s.split(/\s+/).filter(Boolean);

export function readConfig(args: Partial<Record<OptionName, string>>, env: NodeJS.ProcessEnv = process.env): Config {
    const read = (name: OptionName) => args[name] ?? env[`SBX_ACP_RELAY_${name.toUpperCase().replaceAll("-", "_")}`];

    const agent = read("agent");
    if (!agent) throw new Error("--agent or SBX_ACP_RELAY_AGENT is required");

    const maxWait = read("max-wait-seconds");
    const maxWaitSeconds = maxWait ? Number(maxWait) : DEFAULT_MAX_WAIT_SECONDS;
    if (!Number.isFinite(maxWaitSeconds) || maxWaitSeconds <= 0) throw new Error(`invalid max wait seconds: ${maxWait}`);

    const watchArgs = splitArgs(read("watch-tmux-args") ?? DEFAULT_WATCH_TMUX_ARGS);
    return {
        agent: agentProfile(agent),
        sandbox: read("sandbox") || undefined,
        model: read("model") || undefined,
        maxWaitSeconds,
        // 自動で開かない設定でも、watch ツールでは既定のオプションで開けるようにする
        watchTmuxArgs: watchArgs.length ? watchArgs : splitArgs(DEFAULT_WATCH_TMUX_ARGS),
        watchOnStart: watchArgs.length > 0,
    };
}
