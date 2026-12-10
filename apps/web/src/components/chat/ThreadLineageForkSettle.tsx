// Fork-only Settle button for the Lineage list. ThreadRelationshipsControl.tsx is a busy T3 file,
// so it imports this module as one namespace and only holds one-line hook points.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { useThreadActions } from "../../hooks/useThreadActions";
import { stackedThreadToast, toastManager } from "../ui/toast";

export { canSettle, notSettledFork } from "./ThreadLineageForkSettle.logic";

const FORK_SETTLE_CLASS = "items-center gap-1 px-1.5 text-xs font-normal";

/** Added to the row's status label: it hides while the Settle button shows. */
export const STATUS_CLASS = "group-any-hover:hidden group-has-[button+button:focus-visible]:hidden";

/** The row's class; it stays lit while the pointer is on its Settle button. */
export function rowClass(className: string, settle: boolean): string {
  return cn(
    className,
    settle &&
      "has-[button+button:hover]:bg-black/[0.035] dark:has-[button+button:hover]:bg-white/[0.08]",
  );
}

/** Keeps the title clear of the Settle button, in any language. */
export function Spacer() {
  return (
    <span
      aria-hidden
      className={cn(
        FORK_SETTLE_CLASS,
        "invisible -me-1.5 hidden shrink-0 group-any-hover:inline-flex group-has-[button+button:focus-visible]:inline-flex",
      )}
    >
      <CheckIcon className="size-3.5" />
      <T>Settle</T>
    </span>
  );
}

/** The thread sidebar's Settle button, over the row's status while the row is hovered. */
export function Button(props: { readonly forkRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { settleThread } = useThreadActions();
  const settle = async () => {
    const result = await settleThread(props.forkRef);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to settle thread`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    }
  };
  return (
    <button
      type="button"
      aria-label={gt`Settle thread`}
      onClick={() => void settle()}
      className={cn(
        FORK_SETTLE_CLASS,
        "pointer-events-none absolute inset-y-0 right-1 inline-flex cursor-pointer rounded-md text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-any-hover:pointer-events-auto group-any-hover:opacity-100",
      )}
    >
      <CheckIcon aria-hidden className="size-3.5" />
      <T>Settle</T>
    </button>
  );
}
