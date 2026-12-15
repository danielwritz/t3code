import type { ReactNode } from "react";
import { matchesEverything, useEverythingThread } from "./duetEverything";
import { DuetEverythingTasks } from "./DuetEverythingTasks";
import { useStartFreshTask } from "./duetFreshTask";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CornerDownLeftIcon, PlusIcon, SearchIcon } from "lucide-react";
import { use, useRef, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { DuetScheduledTasks } from "./DuetScheduledTasks";
import { DuetTaskList } from "./DuetTaskList";
import { DuetTasksContext } from "./DuetTasksContext";

export function QuickAdd() {
  const gt = useGT();
  const host = use(DuetTasksContext);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const startTask = useStartFreshTask();
  const text = draft.trim();
  const reason =
    host?.sideChatDisabledReason ??
    (!host?.sideChat.available ? gt`Side chats are unavailable in this thread.` : null);
  const submit = async () => {
    if (sending || !host || reason || !text) return;
    setSending(true);
    setFailed(false);
    input.current?.focus();
    const sent = host.threadRef !== null && (await startTask(host.threadRef, text));
    setSending(false);
    if (sent) setDraft("");
    else {
      setFailed(true);
      toastManager.add({ type: "error", title: gt`Could not start task` });
    }
  };
  const box = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <InputGroup size="lg">
        <InputGroupAddon align="inline-start">
          <PlusIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          placeholder={gt`Add a task`}
          aria-label={gt`Add a task`}
          disabled={!!reason}
          readOnly={sending}
          aria-invalid={failed || undefined}
          value={draft}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setFailed(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          {sending ? (
            <Spinner size="xs" tone="muted" />
          ) : text && !reason ? (
            <Button type="submit" variant="ghost-muted" size="icon-xs" aria-label={gt`Start task`}>
              <CornerDownLeftIcon className="size-3.5" />
            </Button>
          ) : (
            <CornerDownLeftIcon className="size-3.5 text-muted-foreground/60" />
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
  return reason ? (
    <SharedTooltipTrigger
      label={reason}
      render={
        <div tabIndex={0} aria-label={reason}>
          {box}
        </div>
      }
    />
  ) : (
    box
  );
}

export function DuetTasksPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const host = use(DuetTasksContext);
  const [saved] = useEverythingThread();
  const global = matchesEverything(saved, threadRef);
  const [query, setQuery] = useState<string | null>(null);
  return (
    <DuetPanelFrame
      query={query}
      setQuery={setQuery}
      add={<QuickAdd />}
      schedules={<DuetScheduledTasks threadRef={threadRef} query={query ?? ""} global={global} />}
    >
      {global ? (
        <DuetEverythingTasks threadRef={threadRef} query={query ?? ""} />
      ) : (
        <DuetTaskList
          threadRef={threadRef}
          isServerThread={host?.isServerThread === true}
          query={query ?? ""}
        />
      )}
    </DuetPanelFrame>
  );
}

export function DuetPanelFrame({
  query,
  setQuery,
  add,
  schedules,
  children,
}: {
  query: string | null;
  setQuery: (query: string | null) => void;
  add: ReactNode;
  schedules: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const [scheduled, setScheduled] = useState(false);
  const search = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border/65">
        <div className="flex h-11 items-center justify-between px-4">
          <ToggleGroup
            variant="default"
            size="sm"
            value={[scheduled ? "scheduled" : "all"]}
            onValueChange={(values) => {
              if (values.length) setScheduled(values[0] === "scheduled");
            }}
            aria-label={gt`Task view`}
          >
            <ToggleGroupItem value="all">
              <span className="px-1.5">
                <T>All</T>
              </span>
            </ToggleGroupItem>
            <ToggleGroupItem value="scheduled">
              <span className="px-1.5">
                <T>Scheduled</T>
              </span>
            </ToggleGroupItem>
          </ToggleGroup>
          <SharedTooltipTrigger
            label={gt`Search tasks`}
            render={
              <Button
                ref={search}
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Search tasks`}
                aria-pressed={query !== null}
                data-pressed={query !== null ? "" : undefined}
                onClick={() => setQuery(query === null ? "" : null)}
              >
                <SearchIcon />
              </Button>
            }
          />
        </div>
        {query !== null && (
          <div className="px-4 pb-2 transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none">
            <Input
              size="sm"
              type="search"
              autoFocus
              placeholder={gt`Search tasks`}
              aria-label={gt`Search tasks`}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery(null);
                  search.current?.focus();
                }
              }}
            />
          </div>
        )}
      </div>
      <ScrollArea scrollFade className="min-h-0 flex-1">
        <div className="px-2 pt-3 pb-6">
          <div hidden={scheduled} className="px-2">
            {add}
          </div>
          {scheduled ? schedules : children}
        </div>
      </ScrollArea>
    </div>
  );
}
