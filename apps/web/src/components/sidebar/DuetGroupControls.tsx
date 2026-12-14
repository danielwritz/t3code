import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ScopedProjectRef,
  type ThreadGroup,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { EllipsisIcon, FolderIcon, FolderPlusIcon, PlusIcon } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";
import type { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { cn, randomUUID } from "~/lib/utils";
import { useProjects, useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { type ThreadGroupDestination } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
  DialogPopup,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuTrigger, MenuPopup, MenuItemDetail } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import {
  type EmptyGroup,
  groupList,
  groupsKey,
  pruneGroups,
  visibleGroups,
} from "./duetEmptyGroups.logic";
import { useEverythingThread } from "../chat/duetEverything";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";

type GroupProps = {
  outline: { id: string; group: ThreadGroup };
  newThreadDestinations: () => readonly ThreadGroupDestination[];
  onNewThread: (ref: ScopedProjectRef) => void;
};
export function DuetGroupNewThreadButton(props: GroupProps) {
  return use(SidebarContext) ? <GroupNewThreadButton {...props} /> : null;
}

function GroupNewThreadButton({ outline, newThreadDestinations, onNewThread }: GroupProps) {
  const gt = useGT();
  const { isMobile } = useSidebarMobile();
  const places = newThreadDestinations();
  if (!places.length) return null;
  const label = gt`New thread in ${{ name: outline.group.name }}`;
  const trigger = (
    <Button
      data-sidebar-action-for={outline.id}
      variant="ghost-muted"
      size="icon-xs"
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => {
        if (places.length === 1) onNewThread(places[0]!.projectRef);
      }}
    >
      <PlusIcon />
    </Button>
  );
  return (
    <div className="shrink-0 opacity-0 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100 [li:hover>&]:opacity-100 [li:focus-within>&]:opacity-100">
      {places.length === 1 ? (
        <SharedTooltipTrigger
          label={label}
          side={isMobile ? "top" : "right"}
          sideOffset={isMobile ? 6 : 36}
          render={trigger}
        />
      ) : (
        <Menu>
          <MenuTrigger render={trigger} />
          <MenuPopup align="end">
            {places.map(({ projectRef, projectLabel, environmentLabel }) => (
              <MenuItem
                key={`${projectRef.environmentId}:${projectRef.projectId}`}
                onClick={() => onNewThread(projectRef)}
              >
                {projectLabel}
                {environmentLabel && <MenuItemDetail>{environmentLabel}</MenuItemDetail>}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

type EditProps = {
  groups: readonly ThreadGroup[];
  close: () => void;
  save: (name: string, start: boolean, match?: ThreadGroup) => void;
  editing?: EmptyGroup;
  full?: boolean;
};
function GroupDialog({ groups, close, save, editing, full }: EditProps) {
  const gt = useGT();
  const [name, setName] = useState(editing?.name ?? "");
  const [start, setStart] = useState(false);
  const value = name.trim();
  const match = groups.find(
    (g) => g.id !== editing?.id && g.name.toLowerCase() === value.toLowerCase(),
  );
  const invalid = !value || /\p{Cc}/u.test(value) || !!(editing && match) || !!(full && !match);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid) save(value, start, match);
          }}
        >
          <DialogHeader>
            <DialogTitle>{editing ? gt`Rename group` : gt`New group`}</DialogTitle>
            {!editing && (
              <DialogDescription>
                <T>Organize related threads in your sidebar.</T>
              </DialogDescription>
            )}
          </DialogHeader>
          <DialogPanel>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              <T>Group name</T>
              <Input
                autoFocus
                value={name}
                maxLength={80}
                aria-label={gt`Group name`}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </label>
            {match ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>A group with this name already exists.</T>
              </p>
            ) : full ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>Use or remove an empty group before creating another.</T>
              </p>
            ) : null}
            {!editing && (
              <label className="mt-4 flex items-center gap-2 text-sm">
                <Checkbox checked={start} onCheckedChange={setStart} />
                <T>Also start a thread in this group</T>
              </label>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={invalid}>
              {editing ? gt`Rename group` : match ? gt`Use group` : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function DuetEmptyGroupHeading({
  group,
  groups,
  remove,
  rename,
  open,
  available,
}: {
  group: EmptyGroup;
  groups: readonly ThreadGroup[];
  remove: () => void;
  rename: (name: string) => void;
  open: () => void;
  available: boolean;
}) {
  const gt = useGT();
  const { isMobile } = useSidebarMobile();
  const id = "group:active:" + group.id;
  const [edit, setEdit] = useState(false);
  const [menu, setMenu] = useState(false);
  const { setNodeRef, transform, transition, isOver } = useSortable({
    id,
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
  });
  const enabled =
    useEnvironmentScope(group.environmentId, AuthOrchestrationOperateScope) && available;
  const label = gt`New thread in ${{ name: group.name }}`;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="group/empty shrink-0 list-none pt-1"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu(true);
      }}
    >
      <div
        className={cn(
          "flex h-8 items-center gap-1 rounded-md group-hover/empty:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
          isOver && "bg-sidebar-row-selected",
        )}
      >
        <button
          type="button"
          data-sidebar-row={id}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-sm font-medium text-sidebar-foreground/75 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => setMenu(true)}
        >
          <FolderIcon className="size-3.5 shrink-0 text-icon-muted" />
          <span className="truncate">{group.name}</span>
          <span className="text-xs font-normal text-secondary-label">0</span>
        </button>
        <div className="flex opacity-0 group-focus-within/empty:opacity-100 group-hover/empty:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            side={isMobile ? "top" : "right"}
            sideOffset={isMobile ? 6 : 36}
            label={enabled ? label : gt`Project unavailable`}
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={label}
                disabled={!enabled}
                data-sidebar-action-for={id}
                onClick={open}
              >
                <PlusIcon />
              </Button>
            }
          />
          <Menu open={menu} onOpenChange={setMenu}>
            <MenuTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={gt`Group actions for ${{ name: group.name }}`}
                  data-sidebar-action-for={id}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem disabled={!enabled} onClick={open}>
                <T>New thread in group</T>
              </MenuItem>
              <MenuItem onClick={() => setEdit(true)}>
                <T>Rename group</T>
              </MenuItem>
              <MenuItem onClick={remove}>
                <T>Remove empty group</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      <div
        className={cn(
          "ms-7 mt-1 rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground",
          isOver ? "border-ring bg-sidebar-row-selected" : "border-border",
        )}
      >
        <T>No threads yet. Drop a thread or click +</T>
      </div>
      {edit && (
        <GroupDialog
          editing={group}
          groups={groups}
          close={() => setEdit(false)}
          save={(name) => {
            rename(name);
            setEdit(false);
          }}
        />
      )}
    </li>
  );
}

type NewThreadContext = ReturnType<typeof useHandleNewThread>;

function useSidebarData(context: NewThreadContext) {
  const [saved] = useEverythingThread();
  const viewed = context.activeThread ?? context.activeDraftThread ?? context.defaultProjectRef;
  const canCreate = useEnvironmentScope(
    viewed?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const gt = useGT();
  const { setOpenMobile } = useSidebarMobile();
  const [show, setShow] = useState(false);
  const [stored, write] = useLocalStorage(groupsKey, [], groupList);
  const shells = useQuietThreadShells();
  const configs = useServerConfigs();
  const connected = useConnectedEnvironmentIds();
  const folders = useClientSettings((s) => s.boringSidebarEnabled);
  const projects = useProjects();
  return {
    saved,
    viewed,
    canCreate,
    gt,
    setOpenMobile,
    show,
    setShow,
    stored,
    write,
    shells,
    configs,
    connected,
    folders,
    projects,
  };
}

// Only the enabled sidebar mounts storage, environment and thread subscriptions.
export const SidebarContext = createContext<ReturnType<typeof useSidebarData> | null>(null);

export function SidebarProvider({
  context,
  children,
}: {
  context: NewThreadContext;
  children: ReactNode;
}) {
  return <SidebarContext value={useSidebarData(context)}>{children}</SidebarContext>;
}

export function useDuetEmptyGroups(
  context: NewThreadContext,
  scope: ReadonlySet<string> | null,
  outlines: ReadonlyMap<string, { group: ThreadGroup }>,
) {
  const data = use(SidebarContext);
  if (!data)
    return {
      items: [],
      destination: (id: string | null) => (id === null ? null : outlines.get(id)?.group),
      withButton: (menu: ReactNode) => menu,
      render: () => null,
    };
  const {
    viewed,
    canCreate,
    gt,
    setOpenMobile,
    show,
    setShow,
    stored,
    write,
    shells,
    configs,
    connected,
    folders,
    projects,
  } = data;
  const enabled = new Set(connected.filter((id) => configs.get(id)?.settings.threadGroupsEnabled));
  const real = new Map(shells.flatMap((t) => (t.group ? [[t.group.id, t.group] as const] : [])));
  const ids = new Set(real.keys());
  const pending = pruneGroups(stored, ids);
  const visible = folders ? [] : visibleGroups(pending, outlines, enabled, scope);
  const groups = [...real.values(), ...pending];
  const byId = new Map(visible.map(({ id, name }) => [id, { id, name }]));
  const open = (ref: ScopedProjectRef, group: ThreadGroup) => {
    setOpenMobile(false);
    void context.handleNewThread(scopeProjectRef(ref.environmentId, ref.projectId), {
      group: { id: group.id, name: group.name },
    });
  };
  const header =
    viewed && enabled.has(viewed.environmentId) && canCreate && !folders ? (
      <>
        <SidebarHeaderIconButton label={gt`New group`} onClick={() => setShow(true)}>
          <FolderPlusIcon />
        </SidebarHeaderIconButton>
        {show && (
          <GroupDialog
            groups={groups}
            full={pending.length >= 50}
            close={() => setShow(false)}
            save={(name, start, match) => {
              const { environmentId, projectId } = viewed;
              const group = match ?? { id: randomUUID(), name };
              if (!match)
                write((list) => [
                  ...pruneGroups(list, ids),
                  { ...group, environmentId, projectId, createdAt: new Date().toISOString() },
                ]);
              setShow(false);
              if (start) open(pending.find((g) => g.id === group.id) ?? viewed, group);
              else if (match)
                requestAnimationFrame(() =>
                  document
                    .querySelector<HTMLElement>(`[data-sidebar-row$=":${group.id}"]`)
                    ?.focus(),
                );
            }}
          />
        )}
      </>
    ) : null;
  return {
    items: visible.map(({ id }) => ({
      kind: "group" as const,
      section: "active" as const,
      key: "group:active:" + id,
      group: id,
    })),
    destination: (id: string | null) =>
      id === null ? null : (outlines.get(id)?.group ?? byId.get(id)),
    withButton: (menu: ReactNode) => (
      <>
        {menu}
        {header}
        {pending.length !== stored.length && (
          <span
            hidden
            ref={(node) => {
              if (node) write((list) => pruneGroups(list, ids));
            }}
          />
        )}
      </>
    ),
    render: (id: string) => {
      const group = visible.find((g) => g.id === id);
      return (
        group && (
          <DuetEmptyGroupHeading
            key={id}
            group={group}
            groups={groups}
            available={projects.some(
              (p) =>
                p.id === group.projectId &&
                p.environmentId === group.environmentId &&
                !p.archivedAt,
            )}
            remove={() => write((list) => list.filter((g) => g.id !== id))}
            rename={(name) => write((list) => list.map((g) => (g.id === id ? { ...g, name } : g)))}
            open={() => open(group, group)}
          />
        )
      );
    },
  };
}
