// Fork-only: when the user asks a thread to take them somewhere ("take me to the Design Lab
// thread") and its reply links exactly one thread, move the screen there, with a Back toast.
// If they went elsewhere meanwhile, offer a Go toast instead. A voice call stays on its thread.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { type M, msg, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";
import { useVoiceModeStore } from "../voice-mode/voiceModeStore";
import { lookupVoiceTranscript, useVoiceTranscriptStore } from "../voice-mode/voiceTranscriptStore";
import {
  createRunEndTracker,
  decideThreadFocus,
  hasLiveRun,
  type FocusRun,
  type FocusTurnItem,
  type SpokenWords,
} from "./threadFocusRequest";

const TOAST_MS = 8_000;
const TRANSCRIPT_WAIT_MS = 3_000;

interface EndedRun {
  readonly self: ScopedThreadRef;
  readonly run: FocusRun;
  readonly items: ReadonlyArray<FocusTurnItem>;
}

const sameThread = (a: ScopedThreadRef | null, b: ScopedThreadRef) =>
  a !== null && a.environmentId === b.environmentId && a.threadId === b.threadId;

function threadTitle(ref: ScopedThreadRef, m: M): string {
  return (
    appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.title ||
    m(msg("another thread"))
  );
}

function pickTarget(candidates: ReadonlyArray<ScopedThreadRef>): ScopedThreadRef {
  return (
    candidates.find(
      (ref) => appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)) !== null,
    ) ?? candidates[0]!
  );
}

function isOnCall(ref: ScopedThreadRef): boolean {
  return Object.values(useVoiceModeStore.getState().sessions).some((session) =>
    sameThread(session.threadRef, ref),
  );
}

function spokenWords(messageId: string, giveUp: boolean): SpokenWords {
  const entry = lookupVoiceTranscript(useVoiceTranscriptStore.getState(), { messageId });
  if (entry?.status === "ready" && entry.text) return { status: "ready", text: entry.text };
  return { status: giveUp || entry?.status === "unavailable" ? "unavailable" : "pending" };
}

function ThreadFocusWatcher({
  threadRef,
  onLive,
  onRunEnded,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onLive: (ref: ScopedThreadRef, live: boolean) => void;
  readonly onRunEnded: (ended: EndedRun) => void;
}) {
  const state = useEnvironmentThread(threadRef.environmentId, threadRef.threadId);
  const projection = Option.getOrUndefined(state.data);
  const [tracker] = useState(createRunEndTracker);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the live thread projection to act once when a run ends
  useEffect(() => {
    if (!projection) return;
    for (const run of tracker(projection.runs)) {
      onRunEnded({ self: threadRef, run, items: projection.turnItems });
    }
    onLive(threadRef, hasLiveRun(projection.runs));
  }, [onLive, onRunEnded, projection, threadRef, tracker]);
  return null;
}

/** Mounted once in the chat layout. Watches the open thread, threads on a call, and threads it saw start a run. */
export function ThreadFocusFollower() {
  const navigate = useNavigate();
  const m = useMessages();
  const routeRef = useThreadRouteRef();
  const sessions = useVoiceModeStore((state) => state.sessions);
  const [held, setHeld] = useState<ReadonlyMap<string, ScopedThreadRef>>(new Map());
  const routeRefRef = useRef(routeRef);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- run-end handlers read where the user is at that moment
  useEffect(() => {
    routeRefRef.current = routeRef;
  }, [routeRef]);

  const goTo = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const onLive = (ref: ScopedThreadRef, live: boolean) => {
    const key = scopedThreadKey(ref);
    setHeld((current) => {
      if (live === current.has(key)) return current;
      const next = new Map(current);
      if (live) next.set(key, ref);
      else next.delete(key);
      return next;
    });
  };

  const act = (ended: EndedRun, giveUp: boolean) => {
    const decision = decideThreadFocus({
      ...ended,
      spokenWords: (messageId) => spokenWords(messageId, giveUp),
    });
    if (decision.kind === "none") return;
    if (decision.kind === "transcript-pending") {
      setTimeout(() => act(ended, true), TRANSCRIPT_WAIT_MS);
      return;
    }
    const { self } = ended;
    const target = pickTarget(decision.candidates);
    const where = routeRefRef.current;
    if (sameThread(where, target)) return;
    const from = threadTitle(self, m);
    const to = threadTitle(target, m);
    if (decision.kind === "move" && (sameThread(where, self) || isOnCall(self))) {
      goTo(target);
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg`Moved here from ${{ from }}`),
          timeout: TOAST_MS,
          actionProps: {
            children: m(msg("Back")),
            onClick: () => {
              toastManager.close(toastId);
              goTo(self);
            },
          },
        }),
      );
      return;
    }
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg`${{ from }} wants to take you to ${{ to }}`),
        timeout: TOAST_MS,
        actionProps: {
          children: m(msg("Go")),
          onClick: () => {
            toastManager.close(toastId);
            goTo(target);
          },
        },
      }),
    );
  };

  const watched = new Map(held);
  if (routeRef) watched.set(scopedThreadKey(routeRef), routeRef);
  for (const session of Object.values(sessions)) {
    watched.set(scopedThreadKey(session.threadRef), session.threadRef);
  }

  return [...watched].map(([key, ref]) => (
    <ThreadFocusWatcher
      key={key}
      threadRef={ref}
      onLive={onLive}
      onRunEnded={(ended) => act(ended, false)}
    />
  ));
}
