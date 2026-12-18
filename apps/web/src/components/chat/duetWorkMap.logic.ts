import {
  reportedScheduledRunStatus,
  type ScheduledTask,
  type ThreadGroup,
} from "@t3tools/contracts";
import type { DuetMark, DuetTile } from "./duetTasksPanel.logic";

/** The order tiles sort in, and the order their chips show in. */
export const duetMarks = [
  "needs",
  "failed",
  "working",
  "waiting",
  "unknown",
  "done",
] as const satisfies readonly DuetMark[];

/** How many threads stand at each mark: every tile, and every helper at work inside one. */
export function countMarks(tiles: readonly DuetTile[]) {
  const counts: Record<DuetMark, number> = {
    needs: 0,
    failed: 0,
    working: 0,
    waiting: 0,
    unknown: 0,
    done: 0,
  };
  for (const tile of tiles) {
    counts[tile.task.mark] += 1;
    for (const helper of tile.helpers) counts[helper.mark] += 1;
  }
  return counts;
}

export interface WorkMapSection {
  id: string | null;
  group: ThreadGroup | null;
  tiles: DuetTile[];
}

/**
 * The tiles the switched-off marks leave, by thread group. A tile stays while a helper inside it
 * still shows. The `first` group leads, fuller groups follow, and threads in no group come last.
 */
export function groupWorkMap(
  tiles: readonly DuetTile[],
  hidden: ReadonlySet<string>,
  first: string | null = null,
): WorkMapSection[] {
  const sections = new Map<string | null, WorkMapSection>();
  for (const tile of tiles) {
    const helpers = tile.helpers.filter((helper) => !hidden.has(helper.mark));
    if (hidden.has(tile.task.mark) && helpers.length === 0) continue;
    const id = tile.group?.id ?? null;
    const section = sections.get(id) ?? { id, group: tile.group, tiles: [] };
    // A group's icon lives on its members; the first that has one names the section.
    if (!section.group?.icon && tile.group?.icon) section.group = tile.group;
    sections.set(id, section);
    section.tiles.push({ ...tile, helpers });
  }
  const rank = (tile: DuetTile) => duetMarks.indexOf(tile.task.mark);
  const at = (tile: DuetTile) => tile.task.context?.at ?? "";
  for (const section of sections.values()) {
    section.tiles.sort((a, b) => rank(a) - rank(b) || at(b).localeCompare(at(a)));
  }
  return [...sections.values()].sort(
    (a, b) =>
      Number(a.id === null) - Number(b.id === null) ||
      Number(b.id === first) - Number(a.id === first) ||
      b.tiles.length - a.tiles.length ||
      (a.group?.name ?? "").localeCompare(b.group?.name ?? ""),
  );
}

type ScheduleBucket = "failed" | "on" | "off";

export function scheduleBucket(task: ScheduledTask): ScheduleBucket {
  if (!task.enabled) return "off";
  return reportedScheduledRunStatus(task) === "failed" ? "failed" : "on";
}

const localDay = (ms: number) => {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * Tasks with a next run, by the day it falls on in this window's zone: 0 is today, 1 tomorrow.
 * A run that is overdue counts as today.
 */
export function scheduleDays(tasks: readonly ScheduledTask[], nowMs: number) {
  const today = localDay(nowMs);
  const days = new Map<number, ScheduledTask[]>();
  const timed = tasks
    .filter((task) => task.enabled && task.nextRunAt !== null)
    .toSorted((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!));
  for (const task of timed) {
    // Rounding absorbs the hour a clock change adds to or takes from a day.
    const offset = Math.round((localDay(Date.parse(task.nextRunAt!)) - today) / 86_400_000);
    const day = Math.max(0, offset);
    days.set(day, [...(days.get(day) ?? []), task]);
  }
  return [...days].map(([day, list]) => ({ day, tasks: list }));
}

/** A run due on a day before today: under Today it needs its date, not the clock time alone. */
export function overdueDay(nextRunAt: string, nowMs: number) {
  return localDay(Date.parse(nextRunAt)) < localDay(nowMs);
}
