// Fork-only (#36): moves a live call to another thread, from the orb card or by voice. The call
// keeps its orb slot, mute and mic; words already spoken to the old thread still reach it once.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { mSource as m, msg } from "gt-react";

import {
  everythingDraftTarget,
  everythingKey,
  everythingSchema,
} from "~/components/chat/duetEverything";
import { getLocalStorageItem } from "~/hooks/useLocalStorage";
import { useScreenThreadStore } from "~/screenThread/screenThreadState";
import { readThreadShell, readThreadShells } from "~/state/entities";
import { callMoveTarget } from "./assistant/voiceInstructionsPolicy";
import { useVoiceModeStore } from "./voiceModeStore";
import { voiceNarrationQueue } from "./voiceNarrationQueue";

export interface VoiceCallTarget {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
}

type Announce = (threadKey: string, text: string) => void;

/** One short line on a call, in that call's voice. Muted calls only show it as the caption. */
function announceOnCall(threadKey: string, text: string): void {
  const session = useVoiceModeStore.getState().sessions[threadKey];
  if (!session) return;
  voiceNarrationQueue.enqueue({
    threadKey,
    threadTitle: session.title,
    environmentId: session.threadRef.environmentId,
    text,
    priority: "high",
    announceSpeaker: false,
  });
}

/**
 * Moves the call `fromKey` to `to` and says so on the moved call. When `to` already has its own
 * call, the mic moves there instead and both calls stay open. Returns the call now talking.
 */
export function moveVoiceCall(
  fromKey: string,
  to: VoiceCallTarget,
  announce: Announce = announceOnCall,
): string | null {
  const store = useVoiceModeStore.getState();
  const toKey = scopedThreadKey(to.threadRef);
  if (!(fromKey in store.sessions) || toKey === fromKey) return null;
  if (toKey in store.sessions) {
    store.setMicTarget(toKey);
  } else if (!store.transferCall(fromKey, to).ok) {
    return null;
  }
  announce(toKey, m(msg`You’re now talking to ${{ title: to.title }}.`));
  return toKey;
}

/** The saved Everything thread, unless it is still an unsent draft. */
function readVoiceEverythingRef(): ScopedThreadRef | null {
  const saved = getLocalStorageItem(everythingKey, everythingSchema);
  const target = saved ? everythingDraftTarget(saved) : null;
  if (!target || target.draftId) return null;
  return scopeThreadRef(target.environmentId, target.threadId);
}

export interface SpokenMoveDeps {
  /** Threads a spoken name can mean: open ones from the sidebar, not settled work or helpers. */
  readonly threads: () => ReadonlyArray<VoiceCallTarget>;
  readonly everything: () => VoiceCallTarget | null;
  readonly screenThread: () => VoiceCallTarget | null;
  readonly announce: Announce;
}

function readLiveTarget(ref: ScopedThreadRef | null): VoiceCallTarget | null {
  if (ref === null) return null;
  const shell = readThreadShell(ref);
  return shell?.archivedAt === null ? { threadRef: ref, title: shell.title } : null;
}

const appSpokenMoveDeps: SpokenMoveDeps = {
  threads: () =>
    readThreadShells().flatMap((shell) =>
      shell.archivedAt === null &&
      !shell.settledAt &&
      shell.settledOverride !== "settled" &&
      isListedThreadLineage(shell.lineage)
        ? [{ threadRef: scopeThreadRef(shell.environmentId, shell.id), title: shell.title }]
        : [],
    ),
  everything: () => readLiveTarget(readVoiceEverythingRef()),
  screenThread: () => {
    const current = useScreenThreadStore.getState().current;
    return readLiveTarget(current?.kind === "thread" ? current.threadRef : null);
  },
  announce: announceOnCall,
};

const titleWords = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/**
 * Threads whose whole title is the name; failing that, whose title holds the name as words. One
 * word must be the whole title: "move the call to the top" is about code, not a thread.
 */
function threadsNamed(
  name: string,
  threads: ReadonlyArray<VoiceCallTarget>,
): ReadonlyArray<VoiceCallTarget> {
  const wanted = titleWords(name);
  if (wanted.trim().length === 0) return [];
  const exact = threads.filter((thread) => titleWords(thread.title) === wanted);
  if (exact.length > 0 || !wanted.trim().includes(" ")) return exact;
  return threads.filter((thread) => titleWords(thread.title).includes(wanted));
}

/**
 * A spoken "move this call to …" or "back to Everything" on the call `fromKey`. True when the
 * app acted on the words, so no thread gets them. A name that fits more than one thread moves
 * nothing and asks for the full name; a name that fits none is left for the thread to answer.
 */
export function moveVoiceCallBySpeech(
  fromKey: string,
  words: string,
  deps: SpokenMoveDeps = appSpokenMoveDeps,
): boolean {
  if (!(fromKey in useVoiceModeStore.getState().sessions)) return false;
  const target = callMoveTarget(words);
  if (!target) return false;
  if (target.kind !== "named") {
    const to = target.kind === "everything" ? deps.everything() : deps.screenThread();
    return to !== null && moveVoiceCall(fromKey, to, deps.announce) !== null;
  }
  const [to, ...others] = threadsNamed(target.name, deps.threads());
  if (others.length > 0) {
    deps.announce(
      fromKey,
      m(msg`More than one thread matches ${{ name: target.name }}. Say its full name.`),
    );
    return true;
  }
  return to !== undefined && moveVoiceCall(fromKey, to, deps.announce) !== null;
}
