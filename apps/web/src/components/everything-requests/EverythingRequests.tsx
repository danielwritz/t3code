import { useAtomValue } from "@effect/atom-react";
import { minuteTick, toServerClock } from "@t3tools/client-runtime/clock";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
  seedUserInputDraftAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { use, useRef, useState, type ReactNode } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useDuetWorkspace } from "~/duetWorkspace";
import {
  answerContextRecords,
  derivePendingUserInputProgress,
  projectPendingUserInputAnswer,
} from "~/pendingUserInput";
import {
  hasActiveVoiceInputForQuestionRequest,
  questionAttachmentDraftId,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "~/questionAttachments";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useAssistantMessageText,
  useQuietThreadVisibleTurnItems,
  useThreadStatus,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { ApprovalText } from "../chat/ApprovalText";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { matchesEverything, useEverythingThread } from "../chat/duetEverything";
import { PushHooksApprovalDetails } from "../chat/PushHooksApprovalDetails";
import { Button, InlineButton } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  everythingRequestCards,
  everythingRequestNotices,
  everythingRequestThreads,
  sameRequestCards,
  sameRequestNotices,
  type RequestCard,
  type RequestNotice,
} from "./everythingRequests.logic";

const EMPTY_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};

// The shared minute tick, so every reader ages a helper's question by the same "now".
const nowMinuteAtom = Atom.make((get) => {
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(minuteTick.getSnapshot())));
  return minuteTick.getSnapshot();
});

const serverNowAt = (minute: string) => (environmentId: EnvironmentId) =>
  toServerClock(environmentId, Date.parse(`${minute}Z`));

// Without an Everything thread nothing is left out.
const NO_EVERYTHING = "";
const readEverything = (key: string) => (key === NO_EVERYTHING ? null : parseThreadKey(key));

const needsCardsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const threads = everythingRequestThreads(
      get(environmentThreadShells.quietThreadShellsAtom),
      readEverything(key),
      serverNowAt(get(nowMinuteAtom)),
    );
    return everythingRequestCards(
      threads,
      threads.map((thread) => get(environmentThreadDetails.pendingRequestsAtom(thread.ref))),
    );
  }).pipe(
    Atom.withEquality(sameRequestCards),
    Atom.setIdleTTL(0),
    Atom.withLabel(`everything-needs:${key}`),
  ),
);

const noticesAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    everythingRequestNotices(
      get(environmentThreadShells.quietThreadShellsAtom),
      readEverything(key),
    ),
  ).pipe(
    Atom.withEquality(sameRequestNotices),
    Atom.setIdleTTL(0),
    Atom.withLabel(`everything-notices:${key}`),
  ),
);

/** What waits for the user outside Everything: the quiet line, the Tasks count and Needs you. */
export function useEverythingNeeds(everything: ScopedThreadRef | null) {
  const key = everything === null ? NO_EVERYTHING : threadKey(everything);
  const cards = useAtomValue(needsCardsAtom(key));
  const notices = useAtomValue(noticesAtom(key));
  return { cards, notices, count: cards.length + notices.length };
}

/** The cards behind `useEverythingNeeds`, each answered in the thread that asked. */
export function EverythingNeeds({ needs }: { needs: ReturnType<typeof useEverythingNeeds> }) {
  return (
    <BackgroundThreadContext value>
      <div className="flex flex-col gap-2 text-xs" data-everything-needs>
        {needs.cards.map((card) => (
          <RequestCardView key={cardKey(card)} card={card} />
        ))}
        {needs.notices.map((notice) => (
          <NoticeCard key={noticeKey(notice)} notice={notice} />
        ))}
      </div>
    </BackgroundThreadContext>
  );
}

/** The header's Tasks count: the same number as the quiet line and Needs you. */
export function EverythingNeedsCount({ everything }: { everything: ScopedThreadRef }) {
  const { count } = useEverythingNeeds(everything);
  if (count === 0) return null;
  return (
    <span className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-warning px-1 text-3xs font-semibold text-black tabular-nums">
      {count}
    </span>
  );
}

/** One quiet line above Everything's chat box while something waits; the cards live in Tasks. */
export function EverythingRequests({
  threadRef,
  tasksOpen,
}: {
  threadRef: ScopedThreadRef | null;
  tasksOpen: boolean;
}) {
  const duet = useDuetWorkspace();
  const [saved] = useEverythingThread();
  const background = use(BackgroundThreadContext);
  if (!duet || background || tasksOpen || threadRef === null) return null;
  if (!matchesEverything(saved, threadRef)) return null;
  return <QuietLine everything={threadRef} />;
}

function QuietLine({ everything }: { everything: ScopedThreadRef }) {
  const gt = useGT();
  const { count } = useEverythingNeeds(everything);
  if (count === 0) return null;
  return (
    <button
      type="button"
      data-everything-requests
      onClick={() => useRightPanelStore.getState().open(everything, "tasks")}
      className="mb-1 flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-1.5 text-start text-sm text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="min-w-0 flex-1 truncate">
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} thing waits for you`,
            other: part`${{ count }} things wait for you`,
          },
        )}`}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <T>Open Tasks</T>
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </span>
    </button>
  );
}

const cardKey = (card: RequestCard) =>
  JSON.stringify([
    card.thread.environmentId,
    card.thread.threadId,
    card.kind === "approval" ? card.approval.requestId : card.input.requestId,
  ]);

const noticeKey = (notice: RequestNotice) =>
  JSON.stringify([notice.thread.environmentId, notice.thread.threadId, notice.kind]);

/** A wait with no card: the thread itself is where the user ends it. */
function NoticeCard({ notice }: { notice: RequestNotice }) {
  const gt = useGT();
  const text =
    notice.kind === "plan"
      ? gt`A plan is ready for you to approve.`
      : notice.kind === "guests"
        ? gt`Guest messages wait for you to send or dismiss.`
        : (notice.detail ?? gt`It waits for a step only you can do.`);
  return (
    <CardFrame card={notice} label={gt`Waiting on you in ${{ title: notice.title }}`}>
      <p className="px-3 pt-1 pb-2 text-foreground/85">{text}</p>
    </CardFrame>
  );
}

function RequestCardView({ card }: { card: RequestCard }) {
  return card.kind === "approval" ? <ApprovalCard card={card} /> : <QuestionCard card={card} />;
}

function CardFrame({
  card,
  label,
  children,
}: {
  card: Pick<RequestCard, "thread" | "title" | "owner">;
  label: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <section aria-label={label} className="rounded-lg border border-border bg-background">
      <div className="flex items-center gap-2 px-3 pt-2">
        <p className="min-w-0 flex-1 truncate font-medium">
          {card.owner ? `${card.owner.title} · ${card.title}` : card.title}
        </p>
        <InlineButton
          tone="muted"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(card.thread),
            })
          }
        >
          <T>Open thread</T>
        </InlineButton>
      </div>
      {children}
    </section>
  );
}

function ApprovalCard({ card }: { card: Extract<RequestCard, { kind: "approval" }> }) {
  const canRespond = useEnvironmentScope(card.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const gt = useGT();
  const messages = useMessages();
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = card;
  return (
    <CardFrame card={card} label={gt`Approval from ${{ title: card.title }}`}>
      <div className="p-3 pt-1">
        {approval.pushHooks ? (
          <>
            <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
            <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
          </>
        ) : (
          <ApprovalText text={approval.detail || approval.requestKind} />
        )}
        {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
        {approval.responseCapability !== "live" ? (
          <p className="mt-2 text-warning">
            <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
          </p>
        ) : null}
        {approval.reason ? <p className="mt-2 text-muted-foreground">{approval.reason}</p> : null}
        {approval.fullAccessOverride ? (
          <p className="mt-2 text-muted-foreground">
            {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-2">
          <ComposerPendingApprovalActions
            environmentId={card.thread.environmentId}
            requestId={approval.requestId}
            isResponding={responding}
            canRespond={approval.responseCapability === "live"}
            disabled={!canRespond}
            options={approval.options}
            onRespondToApproval={async (requestId, decision) => {
              if (!canRespond || responding) return;
              setResponding(true);
              setError(null);
              const result = await respond({
                environmentId: card.thread.environmentId,
                input: { threadId: card.thread.threadId, requestId, decision },
              });
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                const failure = squashAtomCommandFailure(result);
                setError(
                  failure instanceof Error
                    ? failure.message
                    : gt`Failed to submit approval decision.`,
                );
              }
              setResponding(false);
              return result;
            }}
          />
        </div>
        {error !== null ? (
          <p role="alert" className="mt-2 text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </CardFrame>
  );
}

function QuestionCard({ card }: { card: Extract<RequestCard, { kind: "question" }> }) {
  const { thread, input } = card;
  const { environmentId, threadId } = thread;
  const gt = useGT();
  const m = useMessages();
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, { reportFailure: false });
  const inFlight = useRef(false);
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The owning thread's composer reads and writes the same drafts, so a half answer stays in step.
  const draftKey = userInputDraftKey(environmentId, threadId, input.requestId);
  const stored = usePendingUserInputAnswers((state) => state[draftKey] ?? EMPTY_ANSWERS);
  const storedIndex = usePendingUserInputQuestionIndex((state) => state[draftKey] ?? 0);
  const answers = seedUserInputDraftAnswers(input.questions, stored);
  const progress = derivePendingUserInputProgress(input.questions, answers, storedIndex);
  const hasAttachments = useComposerDraftStore((state) =>
    input.questions.some((question) => {
      const draft =
        state.draftsByThreadKey[
          questionAttachmentDraftId(environmentId, threadId, input.requestId, question.id)
        ];
      return draft !== undefined && draft.images.length + draft.files.length > 0;
    }),
  );
  // Files added to an answer are sent from the thread's own composer.
  const needsThread = hasAttachments;
  const question = progress.activeQuestion;

  const readProgress = () =>
    derivePendingUserInputProgress(
      input.questions,
      seedUserInputDraftAnswers(
        input.questions,
        usePendingUserInputAnswers.getState()[draftKey] ?? EMPTY_ANSWERS,
      ),
      usePendingUserInputQuestionIndex.getState()[draftKey] ?? 0,
    );

  const send = async () => {
    if (!canRespond || inFlight.current || input.responseCapability === "not_resumable") return;
    const resolved = buildPendingUserInputAnswers(
      input.questions,
      seedUserInputDraftAnswers(
        input.questions,
        usePendingUserInputAnswers.getState()[draftKey] ?? EMPTY_ANSWERS,
      ),
    );
    if (!resolved) return;
    inFlight.current = true;
    setResponding(true);
    setError(null);
    const store = useComposerDraftStore.getState();
    const threadDraft = store.getComposerDraft(thread);
    const answersForProvider = Object.fromEntries(
      Object.entries(resolved).map(([questionId, answer]) => [
        questionId,
        projectPendingUserInputAnswer(
          answer,
          answerContextRecords(
            store.getComposerDraft(
              questionAttachmentDraftId(environmentId, threadId, input.requestId, questionId),
            ),
            threadDraft,
          ),
        ),
      ]),
    );
    const result = await respond({
      environmentId,
      input: { threadId, requestId: input.requestId, answers: answersForProvider },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to submit user input.")),
      );
    }
    inFlight.current = false;
    setResponding(false);
  };

  // Same steps as the thread's own composer: the last question sends, others move on.
  const advance = () => {
    if (input.responseCapability === "not_resumable") return;
    const current = readProgress();
    if (current.isLastQuestion) {
      if (
        hasActiveVoiceInputForQuestionRequest(
          environmentId,
          threadId,
          input.requestId,
          input.questions,
        )
      ) {
        return;
      }
      void send();
      return;
    }
    if (!current.canAdvance) return;
    usePendingUserInputQuestionIndex.setState((existing) => ({
      ...existing,
      [draftKey]: current.questionIndex + 1,
    }));
  };

  const back = () =>
    usePendingUserInputQuestionIndex.setState((existing) => ({
      ...existing,
      [draftKey]: Math.max(readProgress().questionIndex - 1, 0),
    }));

  const toggleOption = (questionId: string, optionValue: string) => {
    const question = input.questions.find((entry) => entry.id === questionId);
    if (!question || inFlight.current) return false;
    usePendingUserInputAnswers.setState((existing) => ({
      ...existing,
      [draftKey]: {
        ...existing[draftKey],
        [questionId]: togglePendingUserInputOptionSelection(
          question,
          existing[draftKey]?.[questionId],
          optionValue,
        ),
      },
    }));
    return true;
  };

  // The same stored draft as the thread's own answer box, so either place can finish it.
  const typeAnswer = (text: string) => {
    if (!question || inFlight.current) return;
    usePendingUserInputAnswers.setState((existing) => ({
      ...existing,
      [draftKey]: {
        ...existing[draftKey],
        [question.id]: setPendingUserInputCustomAnswer(
          question,
          existing[draftKey]?.[question.id],
          text,
        ),
      },
    }));
  };

  const onDismiss = async (requestId: RuntimeRequestId) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setResponding(true);
    setError(null);
    const result = await dismiss({ environmentId, input: { threadId, requestId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to dismiss the question.")),
      );
    }
    inFlight.current = false;
    setResponding(false);
  };

  const showSubmit = !needsThread && (question?.multiSelect === true || progress.usingCustomAnswer);
  const showStepButtons = showSubmit || (!needsThread && progress.questionIndex > 0);

  return (
    <CardFrame card={card} label={gt`Question from ${{ title: card.title }}`}>
      {needsThread ? (
        <p className="px-3 pt-1 pb-2 text-muted-foreground">
          {question?.question ? (
            <span className="mb-1 block text-foreground/85">{question.question}</span>
          ) : null}
          <T>Open thread to send your answer with its files</T>
        </p>
      ) : (
        <ComposerPendingUserInputPanel
          pendingUserInputs={[input]}
          cwd={undefined}
          threadRef={thread}
          disabled={!canRespond}
          respondingRequestIds={responding ? [input.requestId] : []}
          answers={answers}
          questionIndex={progress.questionIndex}
          onToggleOption={toggleOption}
          onAdvance={advance}
          onDismiss={(requestId) => void onDismiss(requestId)}
        />
      )}
      <MessageBefore thread={thread} requestId={input.requestId} />
      {!needsThread && question && question.allowCustomAnswer !== false ? (
        <div className="px-3 pb-2">
          <Textarea
            size="sm"
            rows={1}
            value={progress.customAnswer}
            placeholder={
              question.options.length > 0 ? gt`Or type your answer` : gt`Type your answer`
            }
            aria-label={gt`Your answer`}
            disabled={!canRespond || responding}
            onChange={(event) => typeAnswer(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              advance();
            }}
          />
        </div>
      ) : null}
      {showStepButtons ? (
        <div className="flex flex-wrap gap-2 px-3 pb-2">
          {progress.questionIndex > 0 ? (
            <Button size="xs" variant="outline" disabled={responding} onClick={back}>
              <T>Previous question</T>
            </Button>
          ) : null}
          {showSubmit ? (
            <Button
              size="xs"
              disabled={responding || !canRespond || !progress.canAdvance}
              onClick={advance}
            >
              {progress.isLastQuestion ? (
                progress.questionIndex > 0 ? (
                  <T>Submit answers</T>
                ) : (
                  <T>Submit answer</T>
                )
              ) : (
                <T>Next question</T>
              )}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error !== null ? (
        <p role="alert" className="px-3 pb-2 text-destructive">
          {error}
        </p>
      ) : null}
    </CardFrame>
  );
}

/** The asking thread's last reply before its question, read only once the user opens it. */
function MessageBefore({
  thread,
  requestId,
}: {
  thread: ScopedThreadRef;
  requestId: RuntimeRequestId;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="px-3 pb-2">
      <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <T>Hide the message</T> : <T>See the message</T>}
      </InlineButton>
      {open ? <LastReply thread={thread} requestId={requestId} /> : null}
    </div>
  );
}

function LastReply({
  thread,
  requestId,
}: {
  thread: ScopedThreadRef;
  requestId: RuntimeRequestId;
}) {
  const status = useThreadStatus(thread);
  const items = useQuietThreadVisibleTurnItems(thread);
  const asked = items.findIndex(
    ({ item }) => item.type === "user_input_request" && item.requestId === requestId,
  );
  const reply = (asked === -1 ? items : items.slice(0, asked)).findLast(
    ({ item }) => item.type === "assistant_message",
  )?.item;
  const text = useAssistantMessageText(thread, reply?.id);
  if (reply?.type !== "assistant_message" || !text?.trim()) {
    return (
      <p className="mt-1 text-muted-foreground">
        {status === "empty" || status === "synchronizing" ? (
          <T>Loading the message…</T>
        ) : (
          <T>No message before this question.</T>
        )}
      </p>
    );
  }
  return (
    <div className="mt-1 max-h-72 overflow-auto rounded-md border border-border px-2.5 py-2">
      <ChatMarkdown
        text={text}
        cwd={undefined}
        threadRef={thread}
        lineBreaks={shouldPreserveAssistantLineBreaks(text)}
        mediaSizes={reply.mediaSizes}
        className="text-foreground/85"
      />
    </div>
  );
}
