import { EnvironmentId, ProjectId, ThreadGroup } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { getLocalStorageItem } from "~/hooks/useLocalStorage";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "~/state/entities";
import { readEnvironment } from "~/state/environments";

export const groupsKey = "t3code:duet-empty-groups:v1";
export const groupList = Schema.Array(
  Schema.Struct({
    ...ThreadGroup.fields,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    createdAt: Schema.String,
  }),
);
export type EmptyGroup = (typeof groupList.Type)[number];
export const pruneGroups = (stored: readonly EmptyGroup[], real: ReadonlySet<string>) =>
  stored.filter((group) => !real.has(group.id));
export function visibleGroups(
  stored: readonly EmptyGroup[],
  outlines: { has: (id: string) => boolean },
  enabled: ReadonlySet<EnvironmentId>,
  scope: ReadonlySet<string> | null,
) {
  return stored.filter(
    (g) =>
      enabled.has(g.environmentId) &&
      !outlines.has(g.id) &&
      (!scope || scope.has(`${g.environmentId}:${g.projectId}`)),
  );
}
export function emptyGroupChoices(): ThreadGroup[] {
  let stored: readonly EmptyGroup[];
  try {
    stored = getLocalStorageItem(groupsKey, groupList) ?? [];
  } catch {
    return [];
  }
  const real = new Set(readThreadShells().flatMap((t) => (t.group ? [t.group.id] : [])));
  return pruneGroups(stored, real)
    .filter(
      (g) =>
        readEnvironmentThreadGroupsEnabled(g.environmentId) &&
        readEnvironment(g.environmentId)?.connection.phase === "connected",
    )
    .map(({ id, name }) => ({ id, name }));
}
