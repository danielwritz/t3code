// Fork-only: the Call Desk drawer's live transcript and Hub board.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BellIcon, WrenchIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  openThreadThroughServer,
  registerThreadOpener,
  setDrawerOpen,
  useCallDeskStore,
  type CallDeskCard,
  type CallDeskLine,
} from "../../voice-mode/callDeskClient";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function CallDeskTranscript() {
  const gt = useGT();
  const lines = useCallDeskStore((s) => s.transcript);
  if (lines.length === 0) {
    return (
      <p className="px-4 py-3 text-xs text-muted-foreground">
        {gt`Start a call and what you both say shows up here.`}
      </p>
    );
  }
  return (
    // The reversed column keeps the newest line in view until the user scrolls up.
    <div className="flex min-h-28 flex-1 flex-col-reverse overflow-y-auto px-4 py-2">
      <ol role="log" aria-label={gt`Call transcript`} className="flex flex-col gap-2">
        {lines.map((line) => (
          <TranscriptLine key={line.id} line={line} />
        ))}
      </ol>
    </div>
  );
}

function TranscriptLine({ line }: { readonly line: CallDeskLine }) {
  const gt = useGT();
  if (line.kind === "break") {
    return <li className="text-center text-2xs text-muted-foreground">{line.text}</li>;
  }
  if (line.kind === "tool" || line.kind === "alert") {
    const Icon = line.kind === "tool" ? WrenchIcon : BellIcon;
    return (
      <li
        data-call-desk-line={line.kind}
        className={cn(
          "flex items-start gap-1.5 rounded-md px-2 py-1 text-xs wrap-anywhere",
          line.isError
            ? "bg-destructive/8 text-destructive-foreground"
            : line.kind === "alert"
              ? "bg-warning-surface text-warning-foreground"
              : "bg-muted/60 text-muted-foreground",
        )}
      >
        <Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
        <span>{line.text}</span>
      </li>
    );
  }
  return (
    <li data-call-desk-line={line.kind} className="text-sm leading-snug wrap-anywhere">
      <span
        className={cn(
          "block text-2xs font-medium",
          line.kind === "user" ? "text-info-foreground" : "text-success-foreground",
        )}
      >
        {line.kind === "user" ? gt`You` : gt`Call Desk`}
      </span>
      {line.text}
    </li>
  );
}

export function CallDeskBoard() {
  const gt = useGT();
  const board = useCallDeskStore((s) => s.board);
  const watcherOk = useCallDeskStore((s) => s.watcherOk);
  const watcherText = useCallDeskStore((s) => s.watcherText);
  const [tab, setTab] = useState<"waiting" | "done">("waiting");
  const cards = board[tab];
  return (
    <section
      aria-label={gt`Hub board`}
      className="flex max-h-56 min-h-24 shrink-0 flex-col border-t border-border"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <span className="text-xs font-medium">{gt`Hub board`}</span>
        <ToggleGroup
          aria-label={gt`Hub board list`}
          value={[tab]}
          onValueChange={([next]) => {
            if (next === "waiting" || next === "done") setTab(next);
          }}
        >
          <Toggle value="waiting">{gt`Waiting ${{ count: board.waiting.length }}`}</Toggle>
          <Toggle value="done">{gt`Done ${{ count: board.done.length }}`}</Toggle>
        </ToggleGroup>
      </div>
      <div className="overflow-y-auto px-2 pb-2">
        {watcherOk ? null : (
          <p className="px-2 pb-1 text-2xs text-warning-foreground">
            {gt`${{ status: watcherText }} Live updates may not arrive.`}
          </p>
        )}
        {cards.length === 0 ? (
          <p className="px-2 pb-1 text-xs text-muted-foreground">
            {tab === "waiting" ? gt`Nothing is waiting on you.` : gt`Nothing finished yet.`}
          </p>
        ) : (
          <ul>
            {cards.map((card) => (
              <li key={card.id}>
                <BoardCard card={card} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Opens a thread in this window. On a phone the drawer covers the thread, so it minimizes. */
function useOpenThreadInApp(): (threadId: string) => boolean {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const coversThread = useMediaQuery("max-sm");
  return (threadId) => {
    if (environmentId === null) return false;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, ThreadId.make(threadId))),
    });
    if (coversThread) setDrawerOpen(false);
    return true;
  };
}

/** Lets the voice agent's `open_thread_in_t3` tool navigate inside T3 instead of via the OS. */
export function CallDeskThreadOpener() {
  const open = useOpenThreadInApp();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registry entry for the call client, held while mounted so voice tool calls can use the router
  useEffect(() => registerThreadOpener(open));
  return null;
}

function BoardCard({ card }: { readonly card: CallDeskCard }) {
  const openThread = useOpenThreadInApp();
  const { threadId } = card;
  const body = (
    <>
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-xs font-medium text-foreground">{card.title}</span>
        <span className="shrink-0 text-2xs text-muted-foreground">{card.at}</span>
      </span>
      <span className="line-clamp-2 text-xs text-muted-foreground">{card.note}</span>
    </>
  );
  if (threadId === null) return <div className="px-2 py-1.5">{body}</div>;
  return (
    <button
      type="button"
      data-call-desk-card={threadId}
      onClick={() => {
        if (!openThread(threadId)) openThreadThroughServer(threadId);
      }}
      className="block w-full cursor-pointer rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {body}
    </button>
  );
}
