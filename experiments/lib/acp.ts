// sbx 内の ACP アダプター（claude-agent-acp など）を `sbx exec -i` で起動し、ACP クライアントとして話すための共通部品。
//
// セキュリティ上の制約をここで担保する:
// - `sbx exec` に -e を付けず、ホストの環境変数・認証情報をサンドボックスに渡さない
// - initialize で fs / terminal の capability を宣言しない。ハンドラーも登録しない（SDK が method not found を返す）
// - session/new の mcpServers は空にする（MCP-over-ACP も使わない）
// - 受信したメッセージは記録するが、認証まわりの中身は伏せる。エージェントの出力は実行しない

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const WORKSPACE = join(REPO_ROOT, "workspace");

export interface AgentProfile {
    // 既定のサンドボックス名（SBX_SANDBOX で変えられる）
    sandbox: string;
    // サンドボックス内で起動する ACP アダプター
    command: string;
    // adapter の package.json
    adapterPackage: string;
    // エージェント本体の CLI
    cli: string;
    // configOptions の model に渡す値。空なら既定のモデルのまま使う
    model: string;
    // 許可の問い合わせを受け取るためのモード
    askMode: string;
    // サンドボックス内の本体のプロセス
    process: RegExp;
    // バックグラウンドで sleep 90 を起動させる指示（cleanup.ts）
    backgroundPrompt: string;
}

const PROFILES: Record<string, AgentProfile> = {
    claude: {
        sandbox: "sbx-acp-relay-claude",
        command: "claude-agent-acp",
        adapterPackage: "/opt/claude-agent-acp/lib/node_modules/@agentclientprotocol/claude-agent-acp/package.json",
        cli: "claude",
        // エイリアスで指定する（default / opus / fable / sonnet / haiku）
        model: "sonnet",
        askMode: "default",
        process: /\/claude --output-format/,
        backgroundPrompt: "Bash ツールの run_in_background を使って `sleep 90` をバックグラウンドで起動してください。起動したら完了を待たずに「起動しました」とだけ答えてください。",
    },
    codex: {
        sandbox: "sbx-acp-relay-codex",
        command: "codex-acp",
        adapterPackage: "/opt/codex-acp/lib/node_modules/@agentclientprotocol/codex-acp/package.json",
        cli: "codex",
        model: process.env.ACP_MODEL ?? "",
        askMode: "read-only",
        process: /codex\S* .*app-server/,
        backgroundPrompt: "シェルのツールで `sleep 90` を起動し、終了を待たずにバックグラウンドのターミナルとして動かしたままにしてください。nohup や & は使わないでください。起動したら「起動しました」とだけ答えてください。",
    },
};

// 検証するエージェント。環境変数 ACP_AGENT で選ぶ（claude か codex。既定は claude）
export const AGENT = process.env.ACP_AGENT || "claude";
if (!Object.hasOwn(PROFILES, AGENT)) throw new Error(`unknown ACP_AGENT: ${AGENT}`);
export const PROFILE = PROFILES[AGENT];

// initialize で宣言する capability。fs と terminal は提供しない
export const CLIENT_CAPABILITIES: acp.ClientCapabilities = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
};

export function sandboxName(): string {
    return process.env.SBX_SANDBOX || PROFILE.sandbox;
}

export function logDir(): string {
    const base = process.env.XDG_RUNTIME_DIR || "/tmp";
    const dir = join(base, "sbx-acp-relay");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

// 端末エスケープの注入を防ぐため、表示前に制御文字を除去する（改行とタブは残す）
export function sanitize(s: string): string {
    return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

// ログに出す前に、認証まわりの中身を伏せる
export function redact(msg: any): any {
    if (!msg || typeof msg !== "object") return msg;
    const m = structuredClone(msg);
    if (typeof m.method === "string" && /(^|\/|_)auth\//.test(m.method)) {
        m.params = "[redacted]";
    }
    if (m.result && typeof m.result === "object") {
        if (Array.isArray(m.result.authMethods)) {
            m.result.authMethods = m.result.authMethods.map((a: any) => ({ id: a?.id, name: a?.name }));
        }
        if ("authStatus" in m.result) m.result.authStatus = "[redacted]";
    }
    return m;
}

export function now(): number {
    return performance.now();
}

export interface PromptResult {
    response: acp.PromptResponse;
    updates: acp.SessionUpdate[];
    text: string;
    wallMs: number;
    ttftMs: number | null;
}

export type PermissionHandler = (req: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>;

export interface StartOptions {
    sandbox?: string;
    label: string;
    workdir?: string;
    onPermission?: PermissionHandler;
    quiet?: boolean;
    // 検証用：sbx の代わりに起動するコマンド（ホスト内の偽エージェントなど）
    command?: string[];
}

export class SbxAcp {
    readonly child: ChildProcessWithoutNullStreams;
    readonly agent: acp.ClientContext;
    readonly logFile: string;
    readonly sandbox: string;
    readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
    // クライアントに届いたリクエスト（method 名）。fs/* や terminal/* が来ないかの確認に使う
    readonly inboundRequests: string[] = [];
    private listeners = new Map<string, (u: acp.SessionUpdate) => void>();
    private replay: acp.SessionNotification[] = [];
    private quiet: boolean;
    onPermission: PermissionHandler;

    private constructor(child: ChildProcessWithoutNullStreams, opts: StartOptions) {
        this.child = child;
        this.sandbox = opts.sandbox ?? sandboxName();
        this.quiet = opts.quiet ?? false;
        this.logFile = join(logDir(), `${opts.label}-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
        this.onPermission = opts.onPermission ?? (async () => ({ outcome: { outcome: "cancelled" } }));
        this.exited = new Promise((res) => child.once("exit", (code, signal) => res({ code, signal })));

        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (d: string) => {
            this.log("stderr", { text: d });
            if (!this.quiet) process.stderr.write(`[agent stderr] ${sanitize(d)}`);
        });

        const raw = acp.ndJsonStream(
            Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
            Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        );
        // 送受信のすべてのメッセージを記録するため、ストリームを挟む
        const inbound = raw.readable.pipeThrough(new TransformStream<acp.AnyMessage, acp.AnyMessage>({
            transform: (msg, ctl) => {
                this.log("recv", redact(msg));
                ctl.enqueue(msg);
            },
        }));
        const outbound = new TransformStream<acp.AnyMessage, acp.AnyMessage>({
            transform: (msg, ctl) => {
                this.log("send", redact(msg));
                ctl.enqueue(msg);
            },
        });
        void outbound.readable.pipeTo(raw.writable).catch(() => {});

        const app = acp.client({ name: "sbx-acp-relay-poc" })
            .onRequest(acp.methods.client.session.requestPermission, async (ctx) => {
                this.inboundRequests.push("session/request_permission");
                return this.onPermission(ctx.params);
            })
            .onNotification(acp.methods.client.session.update, (ctx) => {
                const n = ctx.params;
                const l = this.listeners.get(n.sessionId);
                if (l) l(n.update);
                else this.replay.push(n);
            })
            // 未登録のリクエスト（fs/*、terminal/* など）も記録する。応答は SDK の既定（method not found）に任せる
            .onRequest("*", (ctx) => {
                this.inboundRequests.push(ctx.method);
                throw acp.RequestError.methodNotFound(ctx.method);
            })
            .onNotification("*", () => {});
        const conn = app.connect({ readable: inbound, writable: outbound.writable });
        this.agent = conn.agent;
    }

    static start(opts: StartOptions): SbxAcp {
        const sandbox = opts.sandbox ?? sandboxName();
        if (opts.command) {
            const [cmd, ...rest] = opts.command;
            const child = spawn(cmd, rest, { stdio: ["pipe", "pipe", "pipe"] });
            return new SbxAcp(child, { ...opts, sandbox });
        }
        const args = ["exec", "-i", "--no-progress"];
        if (opts.workdir) args.push("-w", opts.workdir);
        args.push(sandbox, PROFILE.command);
        const child = spawn("sbx", args, { stdio: ["pipe", "pipe", "pipe"] });
        return new SbxAcp(child, { ...opts, sandbox });
    }

    log(dir: string, data: unknown): void {
        appendFileSync(this.logFile, JSON.stringify({ t: new Date().toISOString(), dir, data }) + "\n");
    }

    async initialize(protocolVersion = 1): Promise<acp.InitializeResponse> {
        return this.agent.request(acp.methods.agent.initialize, {
            protocolVersion,
            clientCapabilities: CLIENT_CAPABILITIES,
            clientInfo: { name: "sbx-acp-relay-poc", version: "0.0.0" },
        });
    }

    async newSession(cwd = WORKSPACE): Promise<acp.NewSessionResponse> {
        return this.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] });
    }

    // session/load の間に届いた（リプレイの）通知を取り出す
    takeReplay(): acp.SessionNotification[] {
        const r = this.replay;
        this.replay = [];
        return r;
    }

    async setModel(sessionId: string, model = PROFILE.model): Promise<unknown> {
        // モデルの指定が無いエージェントは、既定のモデルのまま使う
        if (!model) return undefined;
        return this.agent.request(acp.methods.agent.session.setConfigOption, {
            sessionId,
            configId: "model",
            value: model,
        } as any);
    }

    async prompt(sessionId: string, text: string, onUpdate?: (u: acp.SessionUpdate) => void): Promise<PromptResult> {
        const updates: acp.SessionUpdate[] = [];
        let textOut = "";
        const t0 = now();
        let ttft: number | null = null;
        this.listeners.set(sessionId, (u) => {
            updates.push(u);
            if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
                if (ttft === null) ttft = now() - t0;
                textOut += u.content.text;
            }
            onUpdate?.(u);
        });
        try {
            const response = await this.agent.request(acp.methods.agent.session.prompt, {
                sessionId,
                prompt: [{ type: "text", text }],
            });
            return { response, updates, text: textOut, wallMs: now() - t0, ttftMs: ttft };
        } finally {
            this.listeners.delete(sessionId);
        }
    }

    async cancel(sessionId: string): Promise<void> {
        await this.agent.notify(acp.methods.agent.session.cancel, { sessionId });
    }

    closeInput(): void {
        this.child.stdin.end();
    }

    async waitExit(timeoutMs: number): Promise<{ code: number | null; signal: NodeJS.Signals | null } | null> {
        return Promise.race([
            this.exited,
            new Promise<null>((res) => setTimeout(() => res(null), timeoutMs).unref()),
        ]);
    }
}

// サンドボックス内のプロセス一覧（残留の確認用）
export function sandboxPs(sandbox = sandboxName()): string {
    const r = spawnSync("sbx", ["exec", "--no-progress", sandbox, "ps", "-eo", "pid,ppid,etime,args"], { encoding: "utf8" });
    return (r.stdout || "") + (r.stderr || "");
}

// エージェント関連のプロセスだけを抜き出す
export function agentProcs(ps: string): string[] {
    return ps.split("\n").filter((l) =>
        /claude|codex|node|sleep/.test(l) && !/ps -eo/.test(l));
}

export function hostSbxExecProcs(): string[] {
    const r = spawnSync("pgrep", ["-af", "sbx exec"], { encoding: "utf8" });
    return (r.stdout || "").split("\n").filter((l) => l && !/pgrep/.test(l));
}

export function summarizeUpdates(updates: acp.SessionUpdate[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const u of updates) counts[u.sessionUpdate] = (counts[u.sessionUpdate] ?? 0) + 1;
    return counts;
}

export function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}
