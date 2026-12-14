import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useQuietThreadShells } from "~/state/entities";
import { threadFamilies } from "~/state/threads";
import { DuetRows } from "./DuetTaskList";
import {
  deriveEverythingTasks,
  familyLimit,
  familyOwners,
  type DuetTask,
} from "./duetTasksPanel.logic";

function Family({ owner }: { owner: ScopedThreadRef }) {
  useAtomMount(threadFamilies.mountAtom(owner.environmentId, owner.threadId, "duet"));
  return null;
}

export function useEverythingQueue(everything: ScopedThreadRef | null, query: string) {
  const shells = useQuietThreadShells();
  const owners = familyOwners(shells);
  const tasks = deriveEverythingTasks(shells, everything, query, useMessages());
  const families = owners.slice(0, familyLimit).map((s) => {
    const owner = scopeThreadRef(s.environmentId, s.id);
    return <Family key={scopedThreadKey(owner)} owner={owner} />;
  });
  return { tasks, families, limited: owners.length > familyLimit };
}

export function EverythingRows({
  queue,
  query,
  select,
  selected,
}: {
  queue: ReturnType<typeof useEverythingQueue>;
  query: string;
  select: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  return (
    <>
      {queue.families}
      <DuetRows tasks={queue.tasks} query={query} select={select} selected={selected} />
      {queue.limited && (
        <p className="mt-4 px-2 text-xs text-muted-foreground">
          <T>Finished subagents from the 40 most recent threads are included.</T>
        </p>
      )}
    </>
  );
}

export function DuetEverythingTasks({
  threadRef,
  query,
}: {
  threadRef: ScopedThreadRef;
  query: string;
}) {
  const navigate = useNavigate();
  const queue = useEverythingQueue(threadRef, query);
  return (
    <EverythingRows
      queue={queue}
      query={query}
      select={(task) => void navigate({ to: "/tasks", search: { task: task.key } })}
    />
  );
}
