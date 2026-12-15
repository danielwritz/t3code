import { useOpenThreadFamily } from "../ThreadRouteView";
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { LayersIcon, ListChecksIcon, EllipsisIcon } from "lucide-react";
import { use, useState, type ComponentProps } from "react";
import { SidebarThreadHeader } from "./SidebarThreadHeader";
import { SidebarContext, type useDuetEmptyGroups } from "./DuetGroupControls";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { getLocalStorageItem } from "~/hooks/useLocalStorage";
import { getClientSettings } from "~/hooks/useSettings";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useThreadActions } from "~/hooks/useThreadActions";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import {
  readEnvironmentSupportsAutoSettleOptOut,
  readThreadShell,
  useQuietThreadShell,
  useQuietThreadShells,
} from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  everythingDraftTarget,
  everythingKey,
  everythingPromotionTarget,
  everythingSchema,
  matchesEverything,
  startEverythingDraft,
  useEverythingThread,
  type EverythingPointer,
} from "../chat/duetEverything";
import { Button, InlineButton } from "../ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Dialog, DialogPopup, DialogTitle, DialogHeader } from "../ui/dialog";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
export { useDuetEmptyGroups, SidebarProvider } from "./DuetGroupControls";
import { useSidebarDrafts as useDraftRows } from "./SidebarDraftBlock";
export { draftTerminalLabel, SidebarDraftBlock, useDraftTerminalLabels } from "./SidebarDraftBlock";

// Keep the draft out of the jump list as well as the rendered draft block.
export function useSidebarDrafts(...args: Parameters<typeof useDraftRows>) {
  const rows = useDraftRows(...args);
  const saved = use(SidebarContext)?.saved;
  return saved?.draftId
    ? { ...rows, draftIds: rows.draftIds.filter((id) => id !== saved.draftId) }
    : rows;
}

export function useDuetHideEverything(threads: readonly EnvironmentThreadShell[]) {
  const saved = use(SidebarContext)?.saved;
  return saved
    ? threads.filter((t) => !matchesEverything(saved, scopeThreadRef(t.environmentId, t.id)))
    : threads;
}

function Missing({ saved }: { saved: EverythingPointer }) {
  const result = useAtomValue(threadFamilies.familyAtom(saved.environmentId, saved.threadId));
  if (threadFamilyRead(result) === "failed") return <T>Thread unavailable</T>;
  if (
    threadFamilyRead(result) !== "settled" ||
    result._tag !== "Success" ||
    result.value.threads.some((t) => t.id === saved.threadId)
  )
    return null;
  return <T>Thread was archived or removed</T>;
}

let showedProjectFallback = false;

function useEverythingActions() {
  const gt = useGT();
  const [saved, save] = useEverythingThread();
  const { setThreadAutoSettle } = useThreadActions();
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const { handleNewThread, defaultProjectRef, routeDraftId } = useHandleNewThread();
  const scratch = useScratchProject();
  const primary = usePrimaryEnvironmentId();
  const { setOpenMobile } = useSidebarMobile();
  const navigate = useNavigate();
  const [picking, pick] = useState(false);
  const [busy, setBusy] = useState(false);
  const follow = async (ref: ScopedThreadRef, enabled: boolean) => {
    if (
      !getClientSettings().duetWorkspaceEnabled ||
      !readEnvironmentSupportsAutoSettleOptOut(ref.environmentId)
    )
      return false;
    const result = await setThreadAutoSettle(ref, enabled);
    if (result._tag === "Failure")
      toastManager.add({ type: "error", title: gt`Could not change auto-settle behavior` });
    return result._tag === "Success";
  };
  const keep = async (ref: ScopedThreadRef) => {
    if (readThreadShell(ref)?.autoSettleDisabledAt || !(await follow(ref, false))) return;
    const current = getLocalStorageItem(everythingKey, everythingSchema);
    if (matchesEverything(current, ref)) save({ ...ref, autoSettleSetByUs: true });
    else await follow(ref, true);
  };
  const change = (next: EverythingPointer | null) => {
    if (!getClientSettings().duetWorkspaceEnabled || matchesEverything(saved, next)) return;
    save(next);
    if (saved?.autoSettleSetByUs) void follow(saved, true);
    if (next && !next.draftId) void keep(next);
  };
  const promote = (shell: EnvironmentThreadShell) => {
    if (!getClientSettings().duetWorkspaceEnabled) return;
    // Claim the draft before dispatch: Strict Mode and another mounted sidebar can see the same shell.
    const target = everythingPromotionTarget(
      getLocalStorageItem(everythingKey, everythingSchema),
      scopeThreadRef(shell.environmentId, shell.id),
    );
    if (!target) return;
    save(target);
    void keep(target);
    void update({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, title: gt`Everything` },
    }).then((result) => {
      if (result._tag === "Failure")
        toastManager.add({ type: "error", title: gt`Failed to rename thread` });
    });
  };
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const env = scratch.scratchEnvironmentId(primary);
      const project = env ? await scratch.openScratchProject(env) : null;
      if (env && !project) return;
      const dest = project ? scopeProjectRef(project.environmentId, project.id) : defaultProjectRef;
      if (!dest) {
        pick(true);
        return;
      }
      const opened = await startEverythingDraft(dest, routeDraftId, handleNewThread);
      if (opened) {
        change(opened);
        if (!env && !showedProjectFallback) {
          showedProjectFallback = true;
          toastManager.add({
            type: "info",
            title: gt`“No project” is unavailable here. Everything opened in your default project.`,
          });
        }
        setOpenMobile(false);
      }
    } finally {
      setBusy(false);
    }
  };
  const visit = (ref: EverythingPointer) => {
    const target: EverythingPointer | null =
      ref.draftId && readThreadShell(ref)
        ? scopeThreadRef(ref.environmentId, ref.threadId)
        : everythingDraftTarget(ref);
    if (!target) return void start();
    setOpenMobile(false);
    if (target.draftId)
      void navigate({ to: "/draft/$draftId", params: { draftId: target.draftId } });
    else void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) });
  };
  const picker = picking ? (
    <Picker
      close={() => pick(false)}
      choose={(ref) => {
        change(ref);
        pick(false);
        visit(ref);
      }}
    />
  ) : null;
  return { saved, start, change, promote, visit, picker, busy, choose: () => pick(true) };
}

function Picker({ close, choose }: { close: () => void; choose: (ref: ScopedThreadRef) => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const connected = useConnectedEnvironmentIds();
  const choices = useQuietThreadShells().filter(
    (t) =>
      connected.includes(t.environmentId) &&
      !t.archivedAt &&
      !t.deletedAt &&
      !t.delegatedFrom &&
      isListedThreadLineage(t.lineage) &&
      t.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Change Everything thread</T>
          </DialogTitle>
        </DialogHeader>
        <Command
          mode="none"
          value={query}
          onValueChange={setQuery}
          aria-label={gt`Choose a thread`}
        >
          <CommandInput placeholder={gt`Search threads`} />
          <CommandList className="max-h-80 overflow-y-auto">
            {choices.length === 0 && (
              <p className="p-4 text-center text-sm text-muted-foreground">
                <T>No matching threads</T>
              </p>
            )}
            {choices.map((t) => {
              const ref = scopeThreadRef(t.environmentId, t.id);
              const key = scopedThreadKey(ref);
              return (
                <CommandItem key={key} value={key} onClick={() => choose(ref)}>
                  <span className="truncate">{t.title}</span>
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </DialogPopup>
    </Dialog>
  );
}

export function DuetStartEverything() {
  const { saved, visit, start, choose, busy, picker } = useEverythingActions();
  return (
    <>
      <InlineButton
        tone="muted"
        disabled={busy}
        onClick={() => (saved ? (saved.draftId ? visit(saved) : choose()) : void start())}
      >
        <T>Start Everything</T>
      </InlineButton>
      {picker}
    </>
  );
}

export function ThreadHeader({
  groups,
  projectScope,
  ...props
}: ComponentProps<typeof SidebarThreadHeader> & { groups: ReturnType<typeof useDuetEmptyGroups> }) {
  return (
    <>
      {use(SidebarContext) && <DuetTopNav />}
      <SidebarThreadHeader {...props} projectScope={groups.withButton(projectScope)} />
    </>
  );
}

function DuetTopNav() {
  const gt = useGT();
  const { saved, visit, start, choose, change, promote, busy, picker } = useEverythingActions();
  const shell = useQuietThreadShell(saved);
  const route = useThreadRouteTarget();
  const active =
    route?.kind === "server"
      ? matchesEverything(saved, route.threadRef)
      : route?.kind === "draft" && saved?.draftId === route.draftId;
  const tasks = useLocation({ select: (loc) => loc.pathname === "/tasks" });
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebarMobile();
  const connected = useConnectedEnvironmentIds();
  const offline = saved && !connected.includes(saved.environmentId);
  const unavailable = !!saved && !saved.draftId && !shell;
  useOpenThreadFamily(saved, unavailable && !offline);
  return (
    <div className="mb-1 flex flex-col gap-0.5">
      <div className="group/everything relative">
        <SidebarMenuButton
          isActive={active}
          disabled={busy}
          onClick={() =>
            !saved
              ? void start()
              : (offline && !saved.draftId) || unavailable || shell?.archivedAt
                ? choose()
                : visit(saved)
          }
        >
          <LayersIcon />
          <span className="text-sidebar-foreground">
            <T>Everything</T>
          </span>
        </SidebarMenuButton>
        <div className="absolute end-1 top-1 opacity-0 focus-within:opacity-100 group-hover/everything:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Everything actions`} />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={choose}>
                <T>Change Everything thread</T>
              </MenuItem>
              <MenuItem onClick={() => void start()}>
                <T>Start new Everything thread</T>
              </MenuItem>
              {saved && (
                <MenuItem onClick={() => change(null)}>
                  <T>Stop using Everything</T>
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {saved && (
        <div
          className="ps-8 text-xs text-muted-foreground empty:hidden"
          ref={
            saved.draftId && shell
              ? (node) => {
                  if (node) promote(shell);
                }
              : undefined
          }
        >
          {offline ? (
            <T>Machine offline</T>
          ) : shell?.archivedAt ? (
            <T>Thread was archived</T>
          ) : unavailable ? (
            <Missing saved={saved} />
          ) : null}
        </div>
      )}
      <SidebarMenuButton
        isActive={tasks}
        onClick={() => {
          setOpenMobile(false);
          void navigate({ to: "/tasks", search: {} });
        }}
      >
        <ListChecksIcon />
        <span className="text-sidebar-foreground">
          <T>Tasks</T>
        </span>
      </SidebarMenuButton>
      {picker}
      <h2 className="mt-2 border-t border-sidebar-border px-2 pt-3 text-xs font-medium text-sidebar-muted-foreground">
        <T>Threads</T>
      </h2>
    </div>
  );
}
