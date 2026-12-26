// 1 つのサブエージェントを管理する。ターンの待ち行列、結果の組み立て、状態の保存、所有者の排他を受け持つ
import { randomUUID } from "node:crypto";
import { createWriteStream, readFileSync, unlinkSync, writeFileSync, type WriteStream } from "node:fs";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { AcpConnection, requestErrorCode, type DeniedPermission } from "./acp-connection.ts";
import type { AgentProfile } from "./agents.ts";
import { isProcessAlive, sanitize, sessionPaths, type SessionPaths } from "./paths.ts";
import { probeWorkdir } from "./sandbox.ts";

const START_TIMEOUT_MS = 60_000;
const CANCEL_TIMEOUT_MS = 5_000;
const MAX_TURN_HISTORY = 50;
const AUTH_REQUIRED = -32000;

export interface SessionOptions {
    profile: AgentProfile;
    name: string;
    sandbox: string;
    version: string;
    model?: string;
    resume?: string;
    // サンドボックス内の作業ディレクトリ（絶対パス）。省略するとワークスペース
    cwd?: string;
}

export interface SavedState {
    sessionId?: string;
    cwd?: string;
    // 実行中のターンがあるか。MCP サーバーが異常終了すると true のまま残る
    turnRunning?: boolean;
}

export interface Turn {
    id: string;
    clientMessageId?: string;
    message: string;
    status: "queued" | "running" | "done";
    queuedAt: number;
    finishedAt?: number;
    // ACP の stopReason か、このサーバーが決めた error、session_ended、cancelled
    stopReason?: string;
    error?: string;
    // tool_call で区切った応答の文。最後のものが最終応答になる
    segments: string[];
    toolsUsed: Record<string, number>;
    deniedPermissions: DeniedPermission[];
    waiters: Set<() => void>;
}

// 最後の tool_call より後の文を最終応答とする。無ければ、最後に出た文のまとまりを使う
export function finalText(turn: Turn): string {
    const last = turn.segments.findLast((s) => s.trim() !== "") ?? "";
    return sanitize(last).trim();
}

function readOwner(path: string): number | undefined {
    try {
        return Number(readFileSync(path, "utf8").trim());
    } catch {
        return undefined;
    }
}

function acquireOwner(path: string, name: string): void {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            writeFileSync(path, `${process.pid}\n`, { mode: 0o600, flag: "wx" });
            return;
        } catch (e: any) {
            if (e?.code !== "EEXIST") throw e;
        }
        const owner = readOwner(path);
        if (owner !== undefined && isProcessAlive(owner)) {
            const who = owner === process.pid ? "this relay server" : `another relay server (pid ${owner})`;
            throw new Error(`session "${name}" is in use by ${who}; use a different name`);
        }
        // 前の MCP サーバーが異常終了して残ったファイル
        try {
            unlinkSync(path);
        } catch {
            // 既に消えていれば問題ない
        }
    }
    throw new Error(`session "${name}" is in use by another relay server; use a different name`);
}

function releaseOwner(path: string): void {
    if (readOwner(path) !== process.pid) return;
    try {
        unlinkSync(path);
    } catch {
        // 既に消えていれば問題ない
    }
}

export class RelaySession {
    readonly opts: SessionOptions;
    readonly paths: SessionPaths;
    readonly cwd: string;
    sessionId = "";
    alive = true;
    exitReason: string | undefined;
    // 再開したセッションで、前回のターンが終わらないまま失われていたか
    previousTurnLost = false;

    private readonly conn: AcpConnection;
    private readonly events: WriteStream;
    private queue: Turn[] = [];
    private current: Turn | undefined;
    private turns: Turn[] = [];
    private closing = false;
    private ended: Promise<void>;

    private constructor(opts: SessionOptions, cwd: string) {
        this.opts = opts;
        this.cwd = cwd;
        this.paths = sessionPaths(opts.sandbox, opts.name);
        this.events = createWriteStream(this.paths.events, { flags: "w", mode: 0o600 });
        // 記録に失敗しても、サブエージェントとのやり取りは続ける
        this.events.on("error", () => {});
        this.conn = new AcpConnection({
            profile: opts.profile,
            sandbox: opts.sandbox,
            cwd,
            version: opts.version,
            onUpdate: (u) => this.onUpdate(u),
            onPermissionDenied: (d) => this.current?.deniedPermissions.push(d),
            onMessage: (dir, message) => this.log({ type: "acp", dir, message }),
        });
        this.ended = this.conn.exited.then((reason) => this.onExit(reason));
    }

    static async start(opts: SessionOptions): Promise<RelaySession> {
        const paths = sessionPaths(opts.sandbox, opts.name);
        acquireOwner(paths.owner, opts.name);
        let s: RelaySession | undefined;
        try {
            const cwd = await probeWorkdir(opts.sandbox, opts.cwd);
            s = new RelaySession(opts, cwd);
            await s.open();
            return s;
        } catch (e) {
            await s?.close();
            releaseOwner(paths.owner);
            throw e;
        }
    }

    private async open(): Promise<void> {
        const { profile, sandbox, model, resume, name } = this.opts;
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("timed out")), START_TIMEOUT_MS);
        });
        const died = this.conn.exited.then((reason): never => {
            throw new Error(reason);
        });
        try {
            this.sessionId = await Promise.race([this.conn.open(resume, model), died, timeout]);
        } catch (e) {
            // 接続が切れただけのときは、終了の理由のほうが役に立つ
            const reason = requestErrorCode(e) === undefined ? await this.exitReasonWithin(1_000) : undefined;
            const detail = this.conn.stderrTail.length ? `\n${this.conn.stderrTail.join("\n")}` : "";
            throw new Error(`failed to start ${profile.command} in sandbox "${sandbox}": ${reason ?? this.describe(e)}${detail}`);
        } finally {
            clearTimeout(timer);
        }
        if (resume) {
            const last = RelaySession.lastState(sandbox, name);
            this.previousTurnLost = last.sessionId === resume && last.turnRunning === true;
        }
        this.log({ type: "relay", subtype: "started", name, agent: profile.id, sandbox, model: this.model ?? null, cwd: this.cwd, resume: resume ?? null });
    }

    get model(): string | undefined {
        return this.conn.model;
    }

    private log(event: Record<string, unknown>): void {
        if (!this.events.writableEnded) this.events.write(JSON.stringify({ t: new Date().toISOString(), ...event }) + "\n");
    }

    private describe(e: unknown): string {
        if (requestErrorCode(e) === AUTH_REQUIRED) {
            return `authentication required: ${this.opts.profile.label} is not logged in inside sandbox "${this.opts.sandbox}". Ask the user to check the sandbox login.`;
        }
        return sanitize(e instanceof Error ? e.message : String(e));
    }

    private exitReasonWithin(ms: number): Promise<string | undefined> {
        return Promise.race([this.conn.exited, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms).unref())]);
    }

    private onUpdate(u: SessionUpdate): void {
        const t = this.current;
        // ターンの外で届いた通知は、イベントログに残すだけにする
        if (!t) return;
        if (u.sessionUpdate === "tool_call") {
            const kind = sanitize(u.kind ?? "other");
            t.toolsUsed[kind] = (t.toolsUsed[kind] ?? 0) + 1;
            t.segments.push("");
        } else if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
            t.segments[t.segments.length - 1] += u.content.text;
        }
    }

    private onExit(reason: string): void {
        this.alive = false;
        this.exitReason = this.closing ? "stopped" : reason;
        for (const t of [...(this.current ? [this.current] : []), ...this.queue]) {
            this.finish(t, "session_ended", `the sub agent session ended (${this.exitReason})`);
        }
        this.queue = [];
        this.log({ type: "relay", subtype: "ended", reason: this.exitReason });
        this.events.end();
        releaseOwner(this.paths.owner);
    }

    // 1 ターンずつ送る。前のターンの応答を受け取るまで、次のメッセージは送らない
    private pump(): void {
        if (this.current || this.closing || !this.alive) return;
        const t = this.queue.shift();
        if (!t) return;
        t.status = "running";
        this.current = t;
        this.saveState(true);
        this.log({ type: "relay", subtype: "turn_started", turn_id: t.id, message: t.message });
        this.conn.prompt(t.message).then(
            (stopReason) => this.finish(t, stopReason),
            async (e) => {
                // エージェントが返したエラーならセッションは続いている。それ以外は接続が切れている
                if (requestErrorCode(e) === undefined) {
                    if (!(await this.exitReasonWithin(3_000))) await this.conn.close(0);
                    await this.ended;
                }
                this.finish(t, "error", this.describe(e));
            },
        ).then(() => this.pump());
    }

    private finish(t: Turn, stopReason: string, error?: string): void {
        if (t.status === "done") return;
        const wasRunning = t.status === "running";
        t.status = "done";
        t.finishedAt = Date.now();
        t.stopReason = stopReason;
        t.error = error;
        if (wasRunning) {
            this.current = undefined;
            this.saveState(false);
        }
        this.log({ type: "relay", subtype: "turn_finished", turn_id: t.id, stop_reason: stopReason, error: error ?? null });
        for (const w of t.waiters) w();
        t.waiters.clear();
    }

    private saveState(turnRunning: boolean): void {
        const state: SavedState & { updatedAt: string } = { sessionId: this.sessionId, cwd: this.cwd, turnRunning, updatedAt: new Date().toISOString() };
        writeFileSync(this.paths.state, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    }

    // 前回の状態（resume_last で使う）
    static lastState(sandbox: string, name: string): SavedState {
        try {
            const s = JSON.parse(readFileSync(sessionPaths(sandbox, name).state, "utf8"));
            return { sessionId: s.sessionId, cwd: s.cwd, turnRunning: s.turnRunning };
        } catch {
            return {};
        }
    }

    // 同じ clientMessageId のターンがあれば、それを返す（二重送信の防止）
    send(message: string, clientMessageId?: string): { turn: Turn; duplicate: boolean } {
        if (clientMessageId) {
            const dup = this.turns.find((t) => t.clientMessageId === clientMessageId);
            if (dup) return { turn: dup, duplicate: true };
        }
        if (!this.alive || this.closing) throw new Error(`session "${this.opts.name}" is not running (${this.exitReason ?? "stopping"})`);
        const turn: Turn = {
            id: randomUUID(), clientMessageId, message, status: "queued", queuedAt: Date.now(),
            segments: [""], toolsUsed: {}, deniedPermissions: [], waiters: new Set(),
        };
        this.turns.push(turn);
        while (this.turns.length > MAX_TURN_HISTORY) {
            const i = this.turns.findIndex((t) => t.status === "done");
            if (i < 0) break;
            this.turns.splice(i, 1);
        }
        this.queue.push(turn);
        this.pump();
        return { turn, duplicate: false };
    }

    getTurn(id?: string): Turn | undefined {
        return id ? this.turns.find((t) => t.id === id) : this.turns.at(-1);
    }

    // ターンの完了を最大 ms ミリ秒待つ。signal で待つのをやめても、ターンは止めない
    waitTurn(t: Turn, ms: number, signal?: AbortSignal): Promise<void> {
        if (t.status === "done" || signal?.aborted) return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", done);
                t.waiters.delete(done);
                resolve();
            };
            const timer = setTimeout(done, ms);
            signal?.addEventListener("abort", done);
            t.waiters.add(done);
        });
    }

    private cancelQueued(reason: string): string[] {
        const queued = this.queue;
        this.queue = [];
        for (const t of queued) this.finish(t, "cancelled", reason);
        return queued.map((t) => t.id);
    }

    // 実行中のターンを中断し、終わるのを待つ。clearQueue なら待ち行列のターンも取り消す
    async cancel(clearQueue: boolean): Promise<{ turn: Turn | undefined; cancelledQueued: string[] }> {
        const cancelledQueued = clearQueue ? this.cancelQueued("cancelled by the host before it started") : [];
        const turn = this.current;
        if (turn && this.alive) {
            await this.conn.cancel().catch(() => {});
            await this.waitTurn(turn, CANCEL_TIMEOUT_MS);
        }
        return { turn, cancelledQueued };
    }

    // 実行中のターンを中断してから stdin を閉じる
    async close(): Promise<void> {
        if (!this.closing) {
            this.closing = true;
            this.cancelQueued("cancelled because the session was stopped");
            await this.cancel(false);
            await this.conn.close();
        }
        await this.ended;
    }

    snapshot() {
        return {
            name: this.opts.name,
            agent: this.opts.profile.id,
            sandbox: this.opts.sandbox,
            model: this.model ?? null,
            cwd: this.cwd,
            session_id: this.sessionId,
            alive: this.alive,
            exit_reason: this.exitReason ?? null,
            running_turn_id: this.current?.id ?? null,
            queued_turns: this.queue.length,
            turns: this.turns.slice(-10).map((t) => ({ turn_id: t.id, status: t.status, stop_reason: t.stopReason })),
            events_file: this.paths.events,
            stderr_tail: this.alive ? undefined : this.conn.stderrTail,
        };
    }
}
