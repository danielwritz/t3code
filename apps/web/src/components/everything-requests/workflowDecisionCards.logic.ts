import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { classifyCardLink } from "../design-area/designArea.logic";
import type { Look } from "../pick-a-look/pickALook.logic";

export interface WorkflowDecisionChoice {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
  readonly preview: string | null;
  readonly recommended: boolean;
}

export interface WorkflowDecisionBatching {
  readonly quietHours: boolean;
  readonly duringVoiceCall: boolean;
  readonly urgent: boolean;
  readonly queuedUntil: string | null;
  readonly reason: string | null;
}

export interface WorkflowDecisionCard {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly waitName: string;
  readonly workflow: string;
  readonly title: string;
  readonly body: string | null;
  readonly kind: string;
  readonly clickOnly: boolean;
  readonly topicKey: string | null;
  readonly ownerThread: ScopedThreadRef | null;
  readonly ownerTitle: string | null;
  readonly askedAt: string;
  readonly choices: ReadonlyArray<WorkflowDecisionChoice>;
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
  readonly looks: ReadonlyArray<Look> | null;
  readonly batching: WorkflowDecisionBatching | null;
  /** Why the card waits in Snoozed: until an ISO time (maybe indefinite), or `null`: this call. */
  readonly hold: { readonly until: string | null } | null;
  readonly rejectedAttempts: number;
}

/** The user's own choice per card key: brought back (`"awake"`) or snoozed until an ISO time. */
export type WorkflowCardOverrides = Readonly<Record<string, string>>;

export const WORKFLOW_CARD_AWAKE = "awake";

export interface WorkflowWakeContext {
  readonly nowMs: number;
  readonly voiceCallActive: boolean;
  readonly overrides?: WorkflowCardOverrides;
}

export interface WorkflowDecisionGroups {
  readonly active: ReadonlyArray<WorkflowDecisionCard>;
  readonly batched: ReadonlyArray<WorkflowDecisionCard>;
  readonly all: ReadonlyArray<WorkflowDecisionCard>;
}

const MARKDOWN_IMAGE = /^!\[([^\]]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)$/;
const RECOMMENDED_SUFFIX = /\s*\(recommended\)\s*$/i;

function recordField(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function parsePreview(raw: string | null, fallbackName: string) {
  if (raw === null) return null;
  const match = MARKDOWN_IMAGE.exec(raw);
  const alt = match ? match[1]!.trim() || fallbackName : fallbackName;
  const target = match ? match[2]! : raw;
  const source = classifyMarkdownImageSource(target);
  return source._tag === "Blocked" ? null : { alt, source };
}

function parseBatching(raw: unknown): WorkflowDecisionBatching | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const quietHours = recordField(raw, "quietHours") === true;
  const duringVoiceCall = recordField(raw, "duringVoiceCall") === true;
  const urgent = recordField(raw, "urgent") === true;
  const queuedUntil = nonEmptyString(recordField(raw, "queuedUntil"));
  const reason = nonEmptyString(recordField(raw, "reason"));
  if (!quietHours && !duringVoiceCall && !urgent && queuedUntil === null && reason === null) {
    return null;
  }
  return { quietHours, duringVoiceCall, urgent, queuedUntil, reason };
}

function resolveLooks(
  choices: ReadonlyArray<WorkflowDecisionChoice>,
  clickOnly: boolean,
): ReadonlyArray<Look> | null {
  if (choices.length < 2) return null;
  const looks: Look[] = [];
  for (const choice of choices) {
    const parsed = parsePreview(choice.preview, choice.value);
    if (parsed === null) return null;
    const name = choice.value.replace(RECOMMENDED_SUFFIX, "") || choice.value;
    looks.push({
      value: choice.value,
      name,
      suggested: clickOnly ? false : choice.recommended,
      alt: parsed.alt || name,
      source: parsed.source,
    });
  }
  return looks;
}

/**
 * Whether a card waits in Snoozed right now. The user's own choice wins; otherwise a quiet-hours
 * card waits until its `queuedUntil`, and a card held for a call waits while a call is on.
 */
function workflowCardHold(
  key: string,
  batching: WorkflowDecisionBatching | null,
  { nowMs, voiceCallActive, overrides }: WorkflowWakeContext,
): WorkflowDecisionCard["hold"] {
  const override = overrides?.[key];
  if (override !== undefined) {
    return override !== WORKFLOW_CARD_AWAKE && Date.parse(override) > nowMs
      ? { until: override }
      : null;
  }
  if (batching === null || batching.urgent || !(batching.quietHours || batching.duringVoiceCall)) {
    return null;
  }
  if (batching.queuedUntil !== null) {
    const wakeMs = Date.parse(batching.queuedUntil);
    if (Number.isFinite(wakeMs)) return wakeMs > nowMs ? { until: batching.queuedUntil } : null;
  }
  return batching.duringVoiceCall && voiceCallActive ? { until: null } : null;
}

/** Keeps overrides only for cards still live in this environment; the same map if none left. */
export function pruneWorkflowCardOverrides(
  overrides: WorkflowCardOverrides,
  environmentId: EnvironmentId,
  liveKeys: ReadonlySet<string>,
): WorkflowCardOverrides {
  const prefix = `${environmentId}\u0000`;
  const stale = Object.keys(overrides).filter(
    (key) => key.startsWith(prefix) && !liveKeys.has(key),
  );
  if (stale.length === 0) return overrides;
  const kept = { ...overrides };
  for (const key of stale) delete kept[key];
  return kept;
}

/**
 * Converts live workflow questions into normalized decision cards, oldest first. Without a wake
 * context (Call Helper's board, which only runs during a call) the clock is now and a call is on.
 */
export function workflowDecisionCards(
  environmentId: EnvironmentId,
  snapshot: Pick<WorkflowRunsSnapshot, "runs" | "questions"> | null | undefined,
  wake: WorkflowWakeContext = { nowMs: Date.now(), voiceCallActive: true },
): WorkflowDecisionGroups {
  if (!snapshot || snapshot.questions.length === 0) {
    return { active: [], batched: [], all: [] };
  }
  const runById = new Map<string, WorkflowRun>(snapshot.runs.map((run) => [run.runId, run]));
  const all = snapshot.questions
    .map((question): WorkflowDecisionCard => toCard(environmentId, question, runById, wake))
    .toSorted((a, b) => a.askedAt.localeCompare(b.askedAt));
  const active: WorkflowDecisionCard[] = [];
  const batched: WorkflowDecisionCard[] = [];
  for (const card of all) {
    if (card.hold !== null) batched.push(card);
    else active.push(card);
  }
  return { active, batched, all };
}

function parseCardLinks(
  raw: unknown,
): ReadonlyArray<{ readonly label: string; readonly url: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const label = nonEmptyString(recordField(entry, "label"));
    const url = nonEmptyString(recordField(entry, "url"));
    if (label === null || url === null) return [];
    return classifyCardLink(url).kind === "blocked" ? [] : [{ label, url }];
  });
}

function toCard(
  environmentId: EnvironmentId,
  question: WorkflowQuestion,
  runById: ReadonlyMap<string, WorkflowRun>,
  wake: WorkflowWakeContext,
): WorkflowDecisionCard {
  const view = readWorkflowQuestion(question);
  const run = runById.get(question.runId);
  const data = recordField(question.request, "data");
  const kind =
    nonEmptyString(recordField(question.request, "kind")) ??
    nonEmptyString(recordField(data, "kind")) ??
    "pick";
  const clickOnly = recordField(data, "clickOnly") === true || kind === "one-way";

  const rawMeta = recordField(data, "choiceMeta");
  const metaByValue = new Map<string, { preview: string | null; recommended: boolean }>();
  if (Array.isArray(rawMeta)) {
    for (const entry of rawMeta) {
      const value = nonEmptyString(recordField(entry, "value"));
      if (value === null) continue;
      metaByValue.set(value, {
        preview: nonEmptyString(recordField(entry, "preview")),
        // Anti-reflex guarantee: one-way / click-only cards never carry a recommended default.
        recommended: clickOnly ? false : recordField(entry, "recommended") === true,
      });
    }
  }

  const choices: WorkflowDecisionChoice[] = view.choices.map((choice) => {
    const meta = metaByValue.get(choice.value);
    return {
      value: choice.value,
      description: choice.description,
      requireReason: choice.requireReason,
      preview: meta?.preview ?? null,
      recommended: clickOnly ? false : (meta?.recommended ?? false),
    };
  });

  const ownerThreadId = nonEmptyString(recordField(data, "ownerThreadId"));
  const ownerEnvironmentId = nonEmptyString(recordField(data, "ownerEnvironmentId"));
  const ownerThread: ScopedThreadRef | null =
    ownerThreadId === null
      ? null
      : {
          environmentId:
            ownerEnvironmentId === null ? environmentId : EnvironmentId.make(ownerEnvironmentId),
          threadId: ThreadId.make(ownerThreadId),
        };
  const ownerTitle =
    nonEmptyString(recordField(data, "ownerThreadTitle")) ??
    (run && run.title !== view.title ? nonEmptyString(run.title) : null);

  const batching = parseBatching(recordField(data, "batching"));
  const key = `${environmentId}\u0000${question.runId}\u0000${question.name}`;
  const rawRejected = recordField(data, "rejectedAttempts");
  const rejectedAttempts = Array.isArray(rawRejected) ? rawRejected.length : 0;

  return {
    key,
    environmentId,
    runId: question.runId,
    waitName: question.name,
    workflow: run?.workflow ?? "decision-card",
    title: view.title,
    body: view.body,
    kind,
    clickOnly,
    topicKey: nonEmptyString(recordField(data, "topicKey")),
    ownerThread,
    ownerTitle,
    askedAt: question.askedAt,
    choices,
    links: parseCardLinks(recordField(question.request, "links")),
    looks: resolveLooks(choices, clickOnly),
    batching,
    hold: workflowCardHold(key, batching, wake),
    rejectedAttempts,
  };
}

/** Finds a revise/notes choice when the user sends pinned picture notes from PickALook. */
export function reviseChoiceForNotes(
  choices: ReadonlyArray<WorkflowDecisionChoice>,
): WorkflowDecisionChoice | null {
  return (
    choices.find((choice) => /\b(?:revise|notes|another round|change)\b/i.test(choice.value)) ??
    null
  );
}

export const ASK_BACK_CANCEL_REASON = "Asked back in thread";

/** Only standalone `decision-card` runs auto-cancel on Ask back; multi-step workflows stay open. */
export function clearsOnAskBack(card: Pick<WorkflowDecisionCard, "workflow">): boolean {
  return card.workflow === "decision-card";
}

/** Formats the queued user message sent to the owning thread when clicking Ask back. */
export function formatAskBackMessage(title: string, note: string, willClearCard: boolean): string {
  if (willClearCard) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- message sent to the owning agent thread, not UI copy
    return `Question about the card "${title}" (not an answer; card cleared from Needs you, open a fresh card if a decision is still needed):\n\n${note}`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- message sent to the owning agent thread, not UI copy
  return `Question about the open card "${title}" (not an answer to it):\n\n${note}`;
}

const TITLE_NOISE = /[\s:,·-]+/;
const titleWords = (text: string) => text.toLowerCase().split(TITLE_NOISE).filter(Boolean);
const startsWithWords = (long: ReadonlyArray<string>, short: ReadonlyArray<string>) =>
  short.length <= long.length && short.every((word, at) => long[at] === word);

/** The card's header: a muted owner line only when it says something the title does not. */
export function cardHeading(card: Pick<WorkflowDecisionCard, "title" | "ownerTitle">): {
  readonly owner: string | null;
  readonly title: string;
} {
  if (card.ownerTitle === null) return { owner: null, title: card.title };
  const owner = titleWords(card.ownerTitle);
  const title = titleWords(card.title);
  if (
    owner.join("") === title.join("") ||
    startsWithWords(owner, title) ||
    startsWithWords(title, owner)
  ) {
    return {
      owner: null,
      title: card.ownerTitle.length > card.title.length ? card.ownerTitle : card.title,
    };
  }
  return { owner: card.ownerTitle, title: card.title };
}

/** The card as one question for the Design Area; its own picture previews ride on each option. */
export function cardDesignQuestion(card: WorkflowDecisionCard, header: string) {
  return {
    id: card.waitName,
    header,
    question: card.title,
    multiSelect: false,
    allowCustomAnswer: false,
    options: card.choices.map((choice) => {
      const look = card.looks?.find((entry) => entry.value === choice.value);
      const preview =
        look && choice.preview !== null && !MARKDOWN_IMAGE.test(choice.preview)
          ? `![${look.alt}](<${choice.preview}>)`
          : choice.preview;
      return {
        // oxlint-disable-next-line t3code/no-untranslated-copy -- the marker designModel reads; never shown
        label: choice.recommended ? `${choice.value} (Recommended)` : choice.value,
        description: choice.description ?? "",
        value: choice.value,
        ...(preview === null ? {} : { preview }),
      };
    }),
  };
}
