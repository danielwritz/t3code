import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Atom } from "effect/reactivity";
import type { ComponentProps } from "react";
import { useThreadStatus } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import { QuestionDesign } from "./DesignArea";
import { sameTurnEntries, turnBeforeAt, type TurnEntry } from "./designArea.logic";

const NO_ENTRIES: ReadonlyArray<TurnEntry> = [];

// Read only while the area is open: it subscribes to the asking thread without visiting it.
const cardTurnAtom = Atom.family((key: string) => {
  const split = key.lastIndexOf("\u0000");
  const ref = parseScopedThreadKey(key.slice(0, split));
  const askedAt = Number(key.slice(split + 1));
  return Atom.make((get): ReadonlyArray<TurnEntry> =>
    ref === null
      ? NO_ENTRIES
      : turnBeforeAt(get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref)), askedAt, (id) =>
          get(environmentThreadDetails.assistantMessageTextAtom(ref, id)),
        ),
  ).pipe(
    Atom.withEquality(sameTurnEntries),
    Atom.setIdleTTL(0),
    Atom.withLabel(`workflow-card-design-turn:${key}`),
  );
});

type CardDesignProps = Omit<ComponentProps<typeof QuestionDesign>, "entries" | "loading"> & {
  /** When the card was asked: the owning thread's turn up to then is what it showed. */
  readonly askedAt: string;
  /** The card's own text, read after the turn's. */
  readonly body: string | null;
};

/** A workflow decision card in the Design Area, with what its owning thread showed before it. */
export function WorkflowCardDesignArea({ askedAt, body, ...props }: CardDesignProps) {
  const turn = useAtomValue(
    cardTurnAtom(`${scopedThreadKey(props.thread)}\u0000${Date.parse(askedAt)}`),
  );
  const status = useThreadStatus(props.thread);
  const entries: ReadonlyArray<TurnEntry> = body?.trim()
    ? [...turn, { kind: "text", text: body }]
    : turn;
  return (
    <QuestionDesign
      {...props}
      entries={entries}
      loading={turn.length === 0 && (status === "empty" || status === "synchronizing")}
    />
  );
}
