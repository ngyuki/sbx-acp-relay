// エージェントごとの違いをまとめる。ほかのファイルでは、エージェントの種類で分岐しない
//
// サンドボックスで実行するコマンドは、ここに書いた固定値だけにする（利用者からは受け取らない）

export interface AgentProfile {
    id: string;
    // 表示用の名前
    label: string;
    // サンドボックス内で起動する ACP アダプター
    command: string;
}

const PROFILES: Record<string, AgentProfile> = {
    claude: { id: "claude", label: "Claude Code", command: "claude-agent-acp" },
    codex: { id: "codex", label: "Codex", command: "codex-acp" },
};

export const AGENT_IDS = Object.keys(PROFILES);

export function agentProfile(id: string): AgentProfile {
    if (!Object.hasOwn(PROFILES, id)) throw new Error(`unknown agent: ${id} (expected ${AGENT_IDS.join(" or ")})`);
    return PROFILES[id];
}
