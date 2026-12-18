import type { VoiceActionReceipt } from "./actionContract";

export interface VoiceExchange {
  readonly role: "user" | "assistant" | "thread";
  readonly text: string;
  readonly atMs: number;
  /** Thread only: title of the thread that read this line aloud. */
  readonly threadTitle?: string;
  /** Assistant/thread only: characters actually played. Absent means the whole line played. */
  readonly spokenChars?: number;
  /**
   * True when an earlier sentence in a merged thread burst finished playing (`spokenChars`) and
   * the final sentence was cut off with unknown character-level progress.
   */
  readonly partialUncertain?: boolean;
  /** Links an interrupted reply and the user turns that followed it. */
  readonly interruptionId?: string;
}

/** How a result reached the user. Only `played` can make it a referent, and only as a candidate. */
export type VoiceResultDelivery = "none" | "held" | "cut-off" | "played";

export interface VoiceCallJob {
  readonly requestId: string;
  readonly label: string;
  readonly threadId: string;
  readonly state: VoiceActionReceipt["state"];
  readonly summary?: string;
  readonly updatedAtMs: number;
  readonly delivery: VoiceResultDelivery;
  /** Order in which a played result finished, compared with when the subject was set. */
  readonly playedSeq?: number;
}

/** Shaped like #44's `VoiceSubject`. Set only by an explicit user reference. */
export type VoiceCallSubject =
  | { readonly kind: "job"; readonly requestId: string }
  | { readonly kind: "thread"; readonly threadId: string; readonly title: string };

export interface VoiceUnresolvedReference {
  readonly phrase: string;
  readonly candidates: ReadonlyArray<string>;
}

export type VoiceReferenceResolution =
  | { readonly kind: "target"; readonly threadId: string; readonly label: string }
  | { readonly kind: "clarify"; readonly candidates: ReadonlyArray<string> };

export interface VoiceCallMemorySnapshot {
  readonly transcript: ReadonlyArray<VoiceExchange>;
  readonly recap: string;
  readonly recent: ReadonlyArray<VoiceExchange>;
  readonly jobs: ReadonlyArray<VoiceCallJob>;
  readonly subject: VoiceCallSubject | null;
  readonly unresolvedReferences: ReadonlyArray<VoiceUnresolvedReference>;
}

const RECENT_LIMIT = 6;
const RECAP_CHARS = 480;
const TERMINAL: ReadonlySet<VoiceActionReceipt["state"]> = new Set([
  "complete",
  "failed",
  "cancelled",
]);

/** Only what was played goes into the recap; a cut line says so. */
const recapLine = (entry: VoiceExchange) => {
  const who =
    entry.role === "thread" && entry.threadTitle ? `thread "${entry.threadTitle}"` : entry.role;
  return entry.spokenChars === undefined
    ? `${who}: ${entry.text}`
    : `${who} (cut off): ${entry.text.slice(0, entry.spokenChars)}`.trimEnd();
};

/** One call's conversation. Each call owns its own instance; nothing is shared or cloned. */
export class VoiceCallMemory {
  private transcript: VoiceExchange[] = [];
  private recap = "";
  private recentStart = 0;
  private readonly jobs = new Map<string, VoiceCallJob>();
  private subject: VoiceCallSubject | null = null;
  private subjectSeq = 0;
  private seq = 0;
  private unresolved: VoiceUnresolvedReference[] = [];
  private openInterruption: string | null = null;

  /** Returns the exchange's index for later playback updates. */
  record(exchange: VoiceExchange): number {
    const linked =
      exchange.role === "user" && this.openInterruption !== null
        ? { ...exchange, interruptionId: this.openInterruption }
        : exchange;
    if (exchange.role === "assistant" || exchange.role === "thread") this.openInterruption = null;
    this.transcript.push(linked);
    this.fold();
    return this.transcript.length - 1;
  }

  /**
   * Records a thread-narrated sentence once playback ends or is interrupted. Consecutive played
   * sentences within an unbroken narration burst merge into one exchange so a multi-sentence reply
   * does not evict prior user/helper turns from the recent window.
   */
  recordThreadLine(input: {
    readonly text: string;
    readonly atMs: number;
    readonly interrupted: boolean;
    readonly threadTitle?: string | undefined;
    readonly playedChars?: number | undefined;
    readonly interruptionId?: string | undefined;
  }): number {
    const text = input.text.trim();
    if (!text) return -1;
    const threadTitle = input.threadTitle?.trim() || undefined;
    const played =
      input.playedChars === undefined
        ? undefined
        : Math.max(0, Math.min(text.length, input.playedChars));
    const cut = input.interrupted && (played === undefined || played < text.length);
    const interruptionId = cut ? input.interruptionId : undefined;
    const lastIndex = this.transcript.length - 1;
    const prev = lastIndex >= 0 ? this.transcript[lastIndex] : undefined;
    const canMerge =
      prev !== undefined &&
      prev.role === "thread" &&
      prev.threadTitle === threadTitle &&
      prev.spokenChars === undefined &&
      prev.interruptionId === undefined;
    const titleField = threadTitle === undefined ? {} : { threadTitle };

    if (canMerge) {
      const mergedText = `${prev.text} ${text}`;
      if (!cut) {
        this.transcript[lastIndex] = {
          role: "thread",
          text: mergedText,
          atMs: input.atMs,
          ...titleField,
        };
        this.openInterruption = null;
        return lastIndex;
      }
      if (played === undefined) {
        this.transcript[lastIndex] = {
          role: "thread",
          text: mergedText,
          atMs: input.atMs,
          ...titleField,
          spokenChars: prev.text.length,
          partialUncertain: true,
          ...(interruptionId === undefined ? {} : { interruptionId }),
        };
      } else {
        const spokenChars = played === 0 ? prev.text.length : prev.text.length + 1 + played;
        this.transcript[lastIndex] = {
          role: "thread",
          text: mergedText,
          atMs: input.atMs,
          ...titleField,
          spokenChars,
          ...(interruptionId === undefined ? {} : { interruptionId }),
        };
      }
      if (interruptionId !== undefined) this.openInterruption = interruptionId;
      return lastIndex;
    }

    if (!cut) {
      return this.record({ role: "thread", text, atMs: input.atMs, ...titleField });
    }
    this.transcript.push({
      role: "thread",
      text,
      atMs: input.atMs,
      ...titleField,
      spokenChars: played ?? 0,
      ...(interruptionId === undefined ? {} : { interruptionId }),
    });
    if (interruptionId !== undefined) this.openInterruption = interruptionId;
    this.fold();
    return this.transcript.length - 1;
  }

  /** A fragment that arrived before the reply joins the user turn it continues. */
  amendLastUser(text: string): void {
    const index = this.transcript.findLastIndex((entry) => entry.role === "user");
    const entry = this.transcript[index];
    if (entry) this.transcript[index] = { ...entry, text };
  }

  /** Unknown progress counts as nothing heard: a partial line never proves the subject landed. */
  markInterrupted(index: number, spokenChars: number, interruptionId: string): void {
    const entry = this.transcript[index];
    if (!entry || entry.role !== "assistant" || entry.spokenChars !== undefined) return;
    this.transcript[index] = { ...entry, spokenChars, interruptionId };
    this.openInterruption = interruptionId;
  }

  markUnplayed(index: number): void {
    const entry = this.transcript[index];
    if (entry?.role === "assistant" && entry.spokenChars === undefined) {
      this.transcript[index] = { ...entry, spokenChars: 0 };
    }
  }

  addJob(input: {
    readonly requestId: string;
    readonly label: string;
    readonly threadId: string;
    readonly atMs: number;
  }): void {
    this.jobs.set(input.requestId, {
      ...input,
      state: "accepted",
      delivery: "none",
      updatedAtMs: input.atMs,
    });
  }

  /** Returns the job once when it first turns terminal; repeats and unknown ids return undefined. */
  applyReceipt(receipt: VoiceActionReceipt, atMs: number): VoiceCallJob | undefined {
    const job = this.jobs.get(receipt.requestId);
    if (!job || TERMINAL.has(job.state)) return undefined;
    const next: VoiceCallJob = {
      ...job,
      state: receipt.state,
      updatedAtMs: atMs,
      ...(receipt.summary === undefined ? {} : { summary: receipt.summary }),
    };
    this.jobs.set(job.requestId, next);
    return TERMINAL.has(next.state) ? next : undefined;
  }

  /** Marks a job failed locally (submit threw); false when it was already terminal. */
  failJob(requestId: string, atMs: number): boolean {
    const job = this.jobs.get(requestId);
    if (!job || TERMINAL.has(job.state)) return false;
    this.jobs.set(requestId, { ...job, state: "failed", updatedAtMs: atMs });
    return true;
  }

  setDelivery(requestId: string, delivery: VoiceResultDelivery): void {
    const job = this.jobs.get(requestId);
    if (!job) return;
    this.jobs.set(requestId, {
      ...job,
      delivery,
      ...(delivery === "played" ? { playedSeq: ++this.seq } : {}),
    });
  }

  setSubject(subject: VoiceCallSubject): void {
    this.subject = subject;
    this.subjectSeq = ++this.seq;
    this.unresolved = [];
  }

  /**
   * "That" means the explicit subject, unless a result finished playing after it was set: the
   * user may now mean either, so ask. Held or cut-off results never count.
   */
  resolveReference(): VoiceReferenceResolution {
    const candidates: Array<{ readonly threadId: string; readonly label: string }> = [];
    const subject = this.subject;
    if (subject?.kind === "thread")
      candidates.push({ threadId: subject.threadId, label: subject.title });
    if (subject?.kind === "job") {
      const job = this.jobs.get(subject.requestId);
      if (job) candidates.push(job);
    }
    for (const job of this.jobs.values()) {
      if (job.playedSeq !== undefined && job.playedSeq > this.subjectSeq) {
        if (!candidates.some((candidate) => candidate.threadId === job.threadId))
          candidates.push(job);
      }
    }
    const only = candidates.length === 1 ? candidates[0] : undefined;
    if (only) return { kind: "target", threadId: only.threadId, label: only.label };
    if (candidates.length > 1)
      return { kind: "clarify", candidates: candidates.map(({ label }) => label) };
    const recent = [...this.jobs.values()].filter((job) => job.state !== "cancelled").reverse();
    return {
      kind: "clarify",
      candidates: [...new Set(recent.map(({ label }) => label))].slice(0, 3),
    };
  }

  addUnresolved(reference: VoiceUnresolvedReference): void {
    this.unresolved = [
      ...this.unresolved.filter(({ phrase }) => phrase !== reference.phrase),
      reference,
    ];
  }

  /** Jobs that have not finished; a closed call keeps these recoverable. */
  openJobs(): ReadonlyArray<VoiceCallJob> {
    return [...this.jobs.values()].filter((job) => !TERMINAL.has(job.state));
  }

  snapshot(): VoiceCallMemorySnapshot {
    return {
      transcript: [...this.transcript],
      recap: this.recap,
      recent: this.transcript.slice(this.recentStart),
      jobs: [...this.jobs.values()],
      subject: this.subject,
      unresolvedReferences: [...this.unresolved],
    };
  }

  private fold(): void {
    const overflow = this.transcript.length - this.recentStart - RECENT_LIMIT;
    if (overflow <= 0) return;
    const folded = this.transcript
      .slice(this.recentStart, this.recentStart + overflow)
      .map(recapLine);
    this.recentStart += overflow;
    this.recap = [this.recap, ...folded].filter(Boolean).join(" | ").slice(-RECAP_CHARS);
  }
}
