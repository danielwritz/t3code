import { minuteTick } from "@t3tools/client-runtime/clock";
import { Atom } from "effect/reactivity";

// The shared minute tick, so every reader ages a helper's question by the same "now".
export const nowMinuteAtom = Atom.make((get) => {
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(minuteTick.getSnapshot())));
  return minuteTick.getSnapshot();
});
