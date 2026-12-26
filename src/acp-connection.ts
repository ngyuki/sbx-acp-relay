// サンドボックス内の ACP アダプターを `sbx exec -i` で起動し、ACP クライアントとして話す
//
// セキュリティ上の制約（notes/design.md の不変条件）をここで担保する:
// - sbx exec に -e を付けず、ホストの環境変数をサンドボックスに渡さない
// - initialize で fs と terminal を提供しないと宣言し、ハンドラーも登録しない
// - mcpServers は常に空にする
// - 許可の問い合わせは、すべて拒否する
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { AgentProfile } from "./agents.ts";
import { assertSandboxName, sanitize } from "./paths.ts";

const STDERR_TAIL_LINES = 20;

const CLIENT_CAPABILITIES: acp.ClientCapabilities = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
};

export interface DeniedPermission {
    title: string;
    kind: string;
}

export interface ConnectionOptions {
    profile: AgentProfile;
    sandbox: string;
    cwd: string;
    version: string;
    onUpdate: (update: acp.SessionUpdate) => void;
    onPermissionDenied: (denied: DeniedPermission) => void;
    // 送受信したメッセージの記録。認証まわりの中身は伏せてから渡す
    onMessage: (dir: "send" | "recv", message: unknown) => void;
}

// ログに残す前に、認証まわりの中身を伏せる
export function redact(message: unknown): unknown {
    if (!message || typeof message !== "object") return message;
    const m = structuredClone(message) as any;
    if (typeof m.method === "string" && /(^|\/|_)auth\w*(\/|$)/.test(m.method) && "params" in m) m.params = "[redacted]";
    if (m.result && typeof m.result === "object") {
        for (const key of ["authMethods", "authStatus"]) if (key in m.result) m.result[key] = "[redacted]";
    }
    return m;
}

function tap(onMessage: (message: unknown) => void): TransformStream<acp.AnyMessage, acp.AnyMessage> {
    return new TransformStream({
        transform(message, controller) {
            onMessage(redact(message));
            controller.enqueue(message);
        },
    });
}

export class AcpConnection {
    // プロセスの終了。理由を表す文字列で解決する（失敗しない）
    readonly exited: Promise<string>;
    readonly stderrTail: string[] = [];
    model: string | undefined;

    private readonly opts: ConnectionOptions;
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly agent: acp.ClientContext;
    private sessionId = "";
    private modelOption: { values: string[] } | undefined;

    constructor(opts: ConnectionOptions) {
        this.opts = opts;
        assertSandboxName(opts.sandbox);
        const child = spawn("sbx", ["exec", "-i", "--no-progress", "-w", opts.cwd, opts.sandbox, opts.profile.command], {
            stdio: ["pipe", "pipe", "pipe"],
        });
        this.child = child;
        this.exited = new Promise((resolve) => {
            child.once("error", (e) => resolve(`failed to run sbx: ${e.message}`));
            child.once("close", (code, signal) => resolve(signal ? `killed by ${signal}` : `exit code ${code}`));
        });
        // 相手が先に終わったときの EPIPE。終了は exited で扱う
        child.stdin.on("error", () => {});
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (data: string) => {
            for (const line of sanitize(data).split("\n")) if (line.trim() !== "") this.stderrTail.push(line);
            this.stderrTail.splice(0, Math.max(0, this.stderrTail.length - STDERR_TAIL_LINES));
        });

        const raw = acp.ndJsonStream(
            Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
            Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        );
        const outbound = tap((m) => opts.onMessage("send", m));
        void outbound.readable.pipeTo(raw.writable).catch(() => {});
        this.agent = acp.client({ name: "sbx-acp-relay" })
            .onRequest(acp.methods.client.session.requestPermission, (ctx) => this.denyPermission(ctx.params))
            .onNotification(acp.methods.client.session.update, (ctx) => {
                if (ctx.params.sessionId === this.sessionId) opts.onUpdate(ctx.params.update);
            })
            .onRequest("*", (ctx) => {
                throw acp.RequestError.methodNotFound(ctx.method);
            })
            .onNotification("*", () => {})
            .connect({ readable: raw.readable.pipeThrough(tap((m) => opts.onMessage("recv", m))), writable: outbound.writable })
            .agent;
    }

    private denyPermission(req: acp.RequestPermissionRequest): acp.RequestPermissionResponse {
        this.opts.onPermissionDenied({
            title: sanitize(req.toolCall.title ?? ""),
            kind: sanitize(req.toolCall.kind ?? "other"),
        });
        const reject = req.options.find((o) => o.kind === "reject_once") ?? req.options.find((o) => o.kind === "reject_always");
        return { outcome: reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" } };
    }

    // セッションを作るか再開し、session_id を返す
    async open(resume: string | undefined, model: string | undefined): Promise<string> {
        const init = await this.agent.request(acp.methods.agent.initialize, {
            protocolVersion: 1,
            clientCapabilities: CLIENT_CAPABILITIES,
            clientInfo: { name: "sbx-acp-relay", version: this.opts.version },
        });
        if (init.protocolVersion !== 1) throw new Error(`unsupported ACP protocol version: ${init.protocolVersion}`);
        const params = { cwd: this.opts.cwd, mcpServers: [] as acp.McpServer[] };
        if (resume) {
            const r = await this.agent.request(acp.methods.agent.session.resume, { ...params, sessionId: resume });
            this.sessionId = resume;
            this.readModel(r?.configOptions);
        } else {
            const r: acp.NewSessionResponse = await this.agent.request(acp.methods.agent.session.new, params);
            this.sessionId = r.sessionId;
            this.readModel(r.configOptions);
        }
        if (model) await this.setModel(model);
        return this.sessionId;
    }

    private readModel(options: acp.SessionConfigOption[] | null | undefined): void {
        const o = options?.find((x) => x.id === "model") as any;
        if (!o) return;
        // 選択肢は、そのまま並ぶ場合とグループに分かれる場合がある
        const values = (o.options ?? []).flatMap((x: any) => (Array.isArray(x.options) ? x.options : [x])).map((x: any) => String(x.value));
        this.modelOption = { values };
        this.model = String(o.currentValue);
    }

    private async setModel(model: string): Promise<void> {
        const values = this.modelOption?.values ?? [];
        if (!values.includes(model)) throw new Error(`unknown model: ${model} (available: ${values.map(sanitize).join(", ") || "none"})`);
        const r = await this.agent.request(acp.methods.agent.session.setConfigOption, { sessionId: this.sessionId, configId: "model", value: model });
        this.model = model;
        this.readModel(r?.configOptions);
    }

    async prompt(text: string): Promise<string> {
        const r = await this.agent.request(acp.methods.agent.session.prompt, { sessionId: this.sessionId, prompt: [{ type: "text", text }] });
        return r.stopReason;
    }

    async cancel(): Promise<void> {
        await this.agent.notify(acp.methods.agent.session.cancel, { sessionId: this.sessionId });
    }

    // stdin を閉じて終了を待つ。終わらなければ sbx exec を止める（stdin の EOF がサンドボックスに届いて片付く）
    async close(timeoutMs = 10_000): Promise<string> {
        this.child.stdin.end();
        const timer = setTimeout(() => this.child.kill("SIGKILL"), timeoutMs);
        try {
            return await this.exited;
        } finally {
            clearTimeout(timer);
        }
    }
}

// エージェントが返したエラー（通信の切断ではないもの）なら、そのコードを返す
export function requestErrorCode(e: unknown): number | undefined {
    return e instanceof acp.RequestError ? e.code : undefined;
}
