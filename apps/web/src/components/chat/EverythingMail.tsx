import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, part, plural, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection, useQuietThreadShells } from "~/state/entities";
import { matchesEverything, useEverythingThread } from "./duetEverything";
import { everythingMail, type Mail } from "./everythingMail.logic";

/** Whether this thread is the Everything thread, whose queue folds other threads' messages away. */
export function useIsEverything(environmentId: EnvironmentId, threadId: ThreadId) {
  const [saved] = useEverythingThread();
  return matchesEverything(saved, { environmentId, threadId });
}

/**
 * Other threads' messages to Everything that this window holds. Reading them subscribes to the
 * Everything thread's first page, as its chat does; older history is never loaded for this.
 */
export function useEverythingMail(everything: ScopedThreadRef | null): Mail[] {
  const projection = useQuietThreadProjection(everything)?.projection ?? null;
  const shells = useQuietThreadShells();
  if (everything === null || projection === null) return [];
  const titles = new Map(
    shells.map((shell) => [
      scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)),
      shell.title,
    ]),
  );
  return everythingMail(projection, everything, (key) => titles.get(key) ?? null);
}

const chevron = "size-3.5 transition-transform duration-150 motion-reduce:transition-none";

function MailLine({ item, sender }: { item: Mail; sender: boolean }) {
  const gt = useGT();
  return (
    <li className="flex items-start gap-2 text-xs">
      <span className="min-w-0 flex-1 line-clamp-2 text-muted-foreground">
        {sender && (
          <span className="font-medium text-foreground">
            {item.senderTitle ?? gt`No sender`}
            {": "}
          </span>
        )}
        {item.line || gt`Message`}
      </span>
      {item.waiting ? (
        <span className="flex shrink-0 items-center gap-1 text-info-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-info" />
          <T>Not read</T>
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
          <CheckIcon aria-hidden className="size-3" />
          <T>Read</T>
        </span>
      )}
    </li>
  );
}

/** A row's messages: the newest one, and the older ones behind a toggle. */
export function MailLines({ mail, sender = false }: { mail: readonly Mail[]; sender?: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [newest, ...older] = mail;
  if (!newest) return null;
  const count = older.length;
  return (
    <div className="ms-8.5 me-2 mb-1.5 flex flex-col gap-1" data-everything-mail="">
      <ul className="flex flex-col gap-1">
        <MailLine item={newest} sender={sender} />
        {open && older.map((item) => <MailLine key={item.id} item={item} sender={sender} />)}
      </ul>
      {count > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {open
            ? gt`Hide older messages`
            : gt`${plural(
                { count },
                {
                  one: part`${{ count }} older message`,
                  other: part`${{ count }} older messages`,
                },
              )}`}
          <ChevronRightIcon aria-hidden className={cn(chevron, open && "rotate-90")} />
        </button>
      )}
    </div>
  );
}

/** Messages whose sender has no Working row: ended, settled, unknown, or no sender at all. */
export function OtherMailRow({ mail }: { mail: readonly Mail[] }) {
  if (mail.length === 0) return null;
  return (
    <li>
      <div className="flex items-center gap-2.5 px-2 pt-2 pb-1">
        <span className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          <T>From other threads</T>
        </span>
      </div>
      <MailLines mail={mail} sender />
    </li>
  );
}
