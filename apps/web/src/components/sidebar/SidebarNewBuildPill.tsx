import { T } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { reloadForNewBuild, useNewBuildReady } from "./newBuildCheck";

export function SidebarNewBuildPill() {
  return <NewBuildPill ready={useNewBuildReady()} onReload={reloadForNewBuild} />;
}

export function NewBuildPill({
  ready,
  onReload,
}: {
  readonly ready: boolean;
  readonly onReload: () => void;
}) {
  // A reload ends a live call, so the button waits until the call is over.
  const onCall = useVoiceModeStore((state) => state.sessionOrder.length > 0);
  if (!ready || onCall) return null;

  return (
    <button
      type="button"
      className="mx-(--sidebar-row-content-inset) flex min-h-7 shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-sidebar-control-surface px-2 py-1.5 text-left text-2xs leading-4 font-medium text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onReload}
    >
      <RefreshCwIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <T>New version ready.</T>
      </span>{" "}
      <span className="shrink-0 underline decoration-muted-foreground/60 underline-offset-3">
        <T>Reload</T>
      </span>
    </button>
  );
}
