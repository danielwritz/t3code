import { useAtomValue } from "@effect/atom-react";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { part, plural, useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleStopIcon,
  CircleCheckIcon,
  CloudOffIcon,
  HourglassIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { threadFamilies } from "~/state/threads";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { DuetRows, RowAction, TaskAge } from "./DuetTaskList";
import { openDuetTask } from "./DuetTasksContext";
import { MailLines } from "./EverythingMail";
import type { Mail } from "./everythingMail.logic";
import type { deriveDuetTasks, DuetMark, DuetTask, DuetTile } from "./duetTasksPanel.logic";
import { countMarks, duetMarks, type WorkMapSection } from "./duetWorkMap.logic";
import { useDuetTasks } from "./useDuetTasks";

const filterSchema = Schema.Struct({
  map: Schema.Array(Schema.String),
  thread: Schema.Array(Schema.String),
  scheduled: Schema.Array(Schema.String),
});
// What each view hides until the user switches it on. Finished threads outnumber the rest.
const filterStart: typeof filterSchema.Type = { map: ["done"], thread: [], scheduled: [] };

/** The chips a view has switched off, remembered in this browser. */
export function useMapFilter(view: keyof typeof filterStart) {
  const [saved, save] = useLocalStorage("t3code:duet-work-map:v1", filterStart, filterSchema);
  const toggle = (id: string) =>
    save((current) => ({
      ...current,
      [view]: current[view].includes(id)
        ? current[view].filter((other) => other !== id)
        : [...current[view], id],
    }));
  return [new Set(saved[view]), toggle] as const;
}

export function MapChips({
  label,
  chips,
  hidden,
  toggle,
  children,
}: {
  label: string;
  chips: ReadonlyArray<{ id: string; label: string; count: number; mark?: ReactNode }>;
  hidden: ReadonlySet<string>;
  toggle: (id: string) => void;
  children?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="mt-3 flex flex-wrap items-center gap-1.5 px-2">
      {chips.map((chip) => {
        const on = !hidden.has(chip.id);
        return (
          <button
            key={chip.id}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(chip.id)}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset pointer-coarse:h-9",
              on
                ? "border-border bg-card text-foreground hover:bg-accent/60"
                : "border-dashed border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {chip.mark}
            <span className={cn(!on && "line-through")}>{chip.label}</span>
            <span className="text-muted-foreground tabular-nums">{chip.count}</span>
          </button>
        );
      })}
      {children}
    </div>
  );
}

/** `error`: a Stopped mark of a run that failed draws red; a plain stop stays muted. */
function MapMark({ mark, still, error }: { mark: DuetMark; still?: boolean; error?: boolean }) {
  const size = "size-4 shrink-0";
  if (mark === "working") {
    return (
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        ref={still ? undefined : observeVisibleAnimation}
        className={cn(
          size,
          "text-info",
          !still && "motion-safe:visible-animate-spin [--animate-spin:spin_6s_steps(48)_infinite]",
        )}
      >
        <circle
          cx="8"
          cy="8"
          r="6.75"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          pathLength="48"
          strokeDasharray="3.6 2.4"
        />
      </svg>
    );
  }
  if (mark === "failed") {
    return error ? (
      <CircleAlertIcon aria-hidden className={cn(size, "text-destructive")} />
    ) : (
      <CircleStopIcon aria-hidden className={cn(size, "text-muted-foreground")} />
    );
  }
  if (mark === "needs") {
    return (
      <MessageCircleQuestionIcon aria-hidden className={cn(size, "text-warning-foreground")} />
    );
  }
  if (mark === "waiting") {
    return <HourglassIcon aria-hidden className={cn(size, "text-muted-foreground")} />;
  }
  if (mark === "unknown") {
    return <CloudOffIcon aria-hidden className={cn(size, "text-muted-foreground")} />;
  }
  return <CircleCheckIcon aria-hidden className={cn(size, "text-success-foreground")} />;
}

function useMarkWords() {
  const gt = useGT();
  return {
    needs: gt`Needs you`,
    failed: gt`Stopped`,
    working: gt`Working`,
    waiting: gt`Waiting`,
    unknown: gt`Not known`,
    done: gt`Done`,
  } satisfies Record<DuetMark, string>;
}

/** What a tile says under its title: the thread's own line, else the word for its mark. */
function useTileLine() {
  const gt = useGT();
  const words = useMarkWords();
  return (task: DuetTask) => {
    if (task.mark === "unknown") return gt`State not known: its machine is out of reach`;
    if (task.mark === "failed") return task.failed ? gt`Stopped with an error` : gt`Stopped`;
    const line = task.line;
    if (line === null) return words[task.mark];
    if (line.kind === "said") return line.text;
    if (line.kind === "asks") return line.text ?? gt`Waiting for an answer`;
    if (line.kind === "plan") return gt`Has a plan for you to approve`;
    const count = line.helpers;
    if (count === 0) {
      return line.job ? gt`Waiting on: ${{ job: line.job }}` : gt`Waiting on another thread`;
    }
    const helpers = gt`${plural(
      { count },
      {
        one: part`Waiting on ${{ count }} helper`,
        other: part`Waiting on ${{ count }} helpers`,
      },
    )}`;
    return line.job ? `${helpers} · ${line.job}` : helpers;
  };
}

const helperLimit = 5;
const always: ReadonlySet<DuetMark> = new Set(["needs", "working", "waiting"]);
const grid = "grid grid-cols-1 gap-2 px-2 @min-[30rem]/work-map:grid-cols-2";
const heading = "mt-4 flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";
const quiet = "mt-4 px-2 text-xs text-muted-foreground";

/** One thread on the map: the tile opens it, and each helper line opens that helper. */
function MapTile({
  tile,
  actionRef,
  open,
  selected,
  mail = [],
}: {
  tile: DuetTile;
  actionRef: ScopedThreadRef;
  open: (task: DuetTask) => void;
  selected?: string | undefined;
  /** Messages the tile's threads sent to Everything, newest first. */
  mail?: readonly Mail[] | undefined;
}) {
  const gt = useGT();
  const words = useMarkWords();
  const lineOf = useTileLine();
  const [all, setAll] = useState(false);
  const { task, helpers } = tile;
  const asks = task.mark === "needs";
  const failed = task.mark === "failed" && task.failed;
  const more = helpers.length - helperLimit;
  return (
    <li
      className={cn(
        "group/task-row relative flex min-w-0 flex-col rounded-lg border bg-card/60 motion-safe:animate-step-in",
        failed
          ? "border-destructive/36"
          : asks
            ? "border-warning/30 bg-warning/8"
            : "border-border/70",
      )}
    >
      <button
        type="button"
        onClick={() => open(task)}
        aria-current={selected === task.key ? "true" : undefined}
        className="flex w-full flex-1 cursor-pointer items-start gap-2 rounded-lg p-2.5 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset aria-[current=true]:bg-accent/60"
      >
        <span className="mt-0.5">
          <MapMark mark={task.mark} error={task.failed} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium break-words text-foreground">
            {task.title}
          </span>
          <span
            className={cn(
              "mt-0.5 line-clamp-2 text-xs break-words",
              failed
                ? "text-destructive"
                : asks
                  ? "text-warning-foreground"
                  : task.mark === "working"
                    ? "text-info-foreground"
                    : "text-muted-foreground",
            )}
          >
            <span className="sr-only">{words[task.mark]}. </span>
            {lineOf(task)}
          </span>
        </span>
        {task.context && <TaskAge at={task.context.at} />}
      </button>
      {helpers.length > 0 && (
        <ul className="flex flex-col px-2 pb-2 ps-8">
          {(all ? helpers : helpers.slice(0, helperLimit)).map((helper) => (
            <li key={helper.key}>
              <button
                type="button"
                onClick={() => open(helper)}
                aria-current={selected === helper.key ? "true" : undefined}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-start text-xs text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset aria-[current=true]:bg-accent/60 pointer-coarse:py-2"
              >
                <MapMark mark={helper.mark} error={helper.failed} still />
                <span className="sr-only">{words[helper.mark]}. </span>
                <span className="min-w-0 flex-1 truncate">{helper.title}</span>
              </button>
            </li>
          ))}
          {more > 0 && !all && (
            <li>
              <button
                type="button"
                onClick={() => setAll(true)}
                className="cursor-pointer rounded-md px-1 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset pointer-coarse:py-2"
              >
                {gt`Show ${{ count: more }} more`}
              </button>
            </li>
          )}
        </ul>
      )}
      <MailLines mail={mail} />
      <RowAction refForTask={actionRef} task={task} />
    </li>
  );
}

/** The chips for a map's marks. The rarer marks show only while a thread stands at them, or switched off. */
function MarkChips({
  tiles,
  hidden,
  toggle,
  needs,
  children,
}: {
  tiles: readonly DuetTile[];
  hidden: ReadonlySet<string>;
  toggle: (id: string) => void;
  needs?: number | undefined;
  children?: ReactNode;
}) {
  const gt = useGT();
  const words = useMarkWords();
  const counts = { ...countMarks(tiles), ...(needs === undefined ? {} : { needs }) };
  return (
    <MapChips
      label={gt`Show threads that are`}
      hidden={hidden}
      toggle={toggle}
      chips={duetMarks
        .filter((mark) => always.has(mark) || counts[mark] > 0 || hidden.has(mark))
        .map((mark) => ({
          id: mark,
          label: words[mark],
          count: counts[mark],
          mark: <MapMark mark={mark} still />,
        }))}
    >
      {children}
    </MapChips>
  );
}

function Sections({
  sections,
  children,
}: {
  sections: readonly WorkMapSection[];
  children: (tile: DuetTile) => ReactNode;
}) {
  const gt = useGT();
  return sections.map((section) => (
    <section key={section.id ?? ""}>
      <h3 className={heading}>
        {section.group && (
          <ThreadGroupIcon icon={section.group.icon} className="size-3.5 shrink-0" />
        )}
        <span className="truncate">{section.group?.name ?? gt`No group`}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          {section.tiles.reduce((count, tile) => count + 1 + tile.helpers.length, 0)}
        </span>
      </h3>
      <ul className={grid}>{section.tiles.map(children)}</ul>
    </section>
  ));
}

/**
 * Everything's work map: every open thread as a tile, by thread group. The chips above it switch
 * each mark on and off.
 */
export function DuetWorkMap({
  tiles,
  sections,
  hidden,
  toggle,
  open,
  selected,
  mail,
  chips,
  needs,
  children,
}: {
  tiles: readonly DuetTile[];
  /** The tiles the chips leave, from `groupWorkMap`. */
  sections: readonly WorkMapSection[];
  hidden: ReadonlySet<string>;
  toggle: (id: string) => void;
  open: (task: DuetTask) => void;
  selected?: string | undefined;
  /** Messages to Everything by the key of the tile whose threads sent them. */
  mail: ReadonlyMap<string, readonly Mail[]>;
  /** Sits at the end of the chips. */
  chips?: ReactNode;
  /** The Needs you chip's count, the same number as the Needs you heading. */
  needs?: number | undefined;
  /** The sections between the chips and the tiles. */
  children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      {tiles.length > 0 && (
        <MarkChips tiles={tiles} hidden={hidden} toggle={toggle} needs={needs}>
          {chips}
        </MarkChips>
      )}
      {children}
      <div className="@container/work-map">
        <Sections sections={sections}>
          {(tile) => (
            <MapTile
              key={tile.task.key}
              tile={tile}
              actionRef={tile.task.context!.ref}
              open={open}
              selected={selected}
              mail={mail.get(tile.task.key)}
            />
          )}
        </Sections>
        {tiles.length > 0 && sections.length === 0 && (
          <p className={quiet}>{gt`Nothing to show. Switch a chip on.`}</p>
        )}
      </div>
    </>
  );
}

export function DuetTaskList({
  threadRef,
  query,
  isServerThread,
}: {
  threadRef: ScopedThreadRef;
  query: string;
  isServerThread: boolean;
}) {
  const { environmentId, threadId } = threadRef;
  useOpenThreadFamily(threadRef, isServerThread);
  const read = threadFamilyRead(useAtomValue(threadFamilies.familyAtom(environmentId, threadId)));
  const family = isServerThread ? read : null;
  const tasks = useDuetTasks(threadRef, query);
  // A search looks for a thread, so it answers from the full list.
  return query.trim() ? (
    <DuetRows threadRef={threadRef} tasks={tasks} query={query} family={family} />
  ) : (
    <ThreadMap threadRef={threadRef} tasks={tasks} family={family} />
  );
}

/** A thread's work map: its own tasks as tiles. Finished helpers stay folded under Resolved. */
function ThreadMap({
  threadRef,
  tasks,
  family,
}: {
  threadRef: ScopedThreadRef;
  tasks: ReturnType<typeof deriveDuetTasks>;
  family: ReturnType<typeof threadFamilyRead> | null;
}) {
  const gt = useGT();
  const [hidden, toggle] = useMapFilter("thread");
  const tiles = tasks.important.map((task): DuetTile => ({ task, helpers: [], group: null }));
  if (tiles.length === 0) {
    return <DuetRows threadRef={threadRef} tasks={tasks} query="" family={family} />;
  }
  const shown = tiles.filter(({ task }) => !hidden.has(task.mark));
  return (
    <>
      <MarkChips tiles={tiles} hidden={hidden} toggle={toggle} />
      <div className="@container/work-map">
        {shown.length > 0 ? (
          <ul className={cn(grid, "mt-4")}>
            {shown.map((tile) => (
              <MapTile
                key={tile.task.key}
                tile={tile}
                actionRef={threadRef}
                open={(task) => openDuetTask(threadRef, task)}
              />
            ))}
          </ul>
        ) : (
          <p className={quiet}>{gt`Nothing to show. Switch a chip on.`}</p>
        )}
      </div>
      <DuetRows
        threadRef={threadRef}
        tasks={{ important: [], resolved: tasks.resolved }}
        query=""
        resolvedOnly
      />
    </>
  );
}
