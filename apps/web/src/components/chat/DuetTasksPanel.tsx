import type { ReactNode } from "react";
import { matchesEverything, useEverythingThread } from "./duetEverything";
import { EverythingRows, useEverythingQueue } from "./DuetEverythingTasks";
import { useStartFreshTask } from "./duetFreshTask";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CircleCheckIcon, CornerDownLeftIcon, PlusIcon, SearchIcon } from "lucide-react";
import { use, useRef, useState } from "react";

import {
  EverythingNeeds,
  EverythingSnoozed,
  useEverythingNeeds,
} from "../everything-requests/EverythingRequests";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { DuetInbox } from "./DuetInbox";
import { DuetScheduledTasks } from "./DuetScheduledTasks";
import { DuetTasksContext, openDuetTask } from "./DuetTasksContext";
import { resolveTaskView, type DuetTask, type DuetTaskView } from "./duetTasksPanel.logic";
import { DuetTaskList } from "./DuetWorkMap";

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
  const frame = {
    query,
    setQuery,
    add: <QuickAdd />,
    schedules: <DuetScheduledTasks threadRef={threadRef} query={query ?? ""} global={global} />,
  };
  if (global) return <EverythingPanel threadRef={threadRef} {...frame} />;
  const list = (
    <DuetTaskList
      threadRef={threadRef}
      isServerThread={host?.isServerThread === true}
      query={query ?? ""}
    />
  );
  return saved ? (
    <ThreadNeedsFrame everything={saved} {...frame}>
      {list}
    </ThreadNeedsFrame>
  ) : (
    <DuetPanelFrame {...frame}>{list}</DuetPanelFrame>
  );
}

/** Another thread's tasks, with Everything's Needs you one switch away. */
function ThreadNeedsFrame({
  everything,
  children,
  ...frame
}: FrameProps & { everything: ScopedThreadRef; children: ReactNode }) {
  const needs = useEverythingNeeds(everything);
  return (
    <DuetPanelFrame
      {...frame}
      needs={{
        count: needs.threads,
        view: (
          <div className="px-2">
            {needs.count > 0 ? (
              <EverythingNeeds needs={needs} />
            ) : (
              <p className="flex items-center gap-2.5 py-2 text-sm text-muted-foreground">
                <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
                <T>Nothing needs you right now.</T>
              </p>
            )}
            <EverythingSnoozed needs={needs} />
          </div>
        ),
      }}
    >
      {children}
    </DuetPanelFrame>
  );
}

type FrameProps = Omit<Parameters<typeof DuetPanelFrame>[0], "children" | "all" | "needs">;

function EverythingPanel({ threadRef, ...frame }: FrameProps & { threadRef: ScopedThreadRef }) {
  const queue = useEverythingQueue(threadRef, frame.query ?? "");
  return (
    <EverythingFrame
      {...frame}
      queue={queue}
      everything={threadRef}
      select={(task) => openDuetTask(threadRef, task)}
    />
  );
}

/** The Everything thread's tasks: what is for the user first, every thread one switch away. */
export function EverythingFrame({
  queue,
  everything,
  select,
  selected,
  ...frame
}: FrameProps & {
  queue: ReturnType<typeof useEverythingQueue>;
  everything: ScopedThreadRef | null;
  select: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  const query = frame.query ?? "";
  const all = <EverythingRows queue={queue} query={query} select={select} selected={selected} />;
  return (
    <DuetPanelFrame {...frame} all={all}>
      {/* A search looks for a thread, so it answers from the full list. */}
      {query.trim() ? (
        all
      ) : (
        <>
          {queue.families}
          <DuetInbox
            everything={everything}
            tasks={queue.tasks}
            open={select}
            selected={selected}
          />
        </>
      )}
    </DuetPanelFrame>
  );
}

function DuetPanelFrame({
  query,
  setQuery,
  add,
  schedules,
  all,
  needs,
  children,
}: {
  query: string | null;
  setQuery: (query: string | null) => void;
  add: ReactNode;
  schedules: ReactNode;
  /** The full list behind a For you view. Without it the children are the full list. */
  all?: ReactNode;
  /** Everything's Needs you in another thread: how many threads wait, and its view. */
  needs?: { count: number; view: ReactNode };
  children: ReactNode;
}) {
  const gt = useGT();
  const [picked, setView] = useState<DuetTaskView>("main");
  const { view, needsTab } = resolveTaskView(picked, {
    all: !!all,
    needs: needs ? needs.count : null,
  });
  const scheduled = view === "scheduled";
  // A search looks for a task in this thread, so it answers from the thread's list.
  const needsView = view === "needs" && needs && !query?.trim() ? needs.view : null;
  const search = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border/65">
        <div className="flex h-11 items-center justify-between px-4">
          <ToggleGroup
            variant="default"
            size="sm"
            value={[view]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "main" || next === "all" || next === "scheduled" || next === "needs") {
                setView(next);
              }
            }}
            aria-label={gt`Task view`}
          >
            <ToggleGroupItem value="main">
              <span className="px-1.5">{all ? <T>For you</T> : <T>All</T>}</span>
            </ToggleGroupItem>
            {all ? (
              <ToggleGroupItem value="all">
                <span className="px-1.5">
                  <T>All threads</T>
                </span>
              </ToggleGroupItem>
            ) : null}
            {needsTab ? (
              <ToggleGroupItem value="needs">
                <span className="flex items-center gap-1 px-1.5">
                  <T>Needs you</T>
                  {needs && needs.count > 0 ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="text-warning-foreground tabular-nums">{needs.count}</span>
                    </>
                  ) : null}
                </span>
              </ToggleGroupItem>
            ) : null}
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
          <div hidden={scheduled || !!needsView} className="px-2">
            {add}
          </div>
          {scheduled ? schedules : (needsView ?? (view === "all" && all ? all : children))}
        </div>
      </ScrollArea>
    </div>
  );
}
