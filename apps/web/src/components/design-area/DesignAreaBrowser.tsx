import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { useThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { previewBridge } from "../preview/previewBridge";
import { PreviewUnreachable } from "../preview/PreviewUnreachable";
import { usePreviewSession } from "../preview/usePreviewSession";
import { Button } from "../ui/button";

// The desktop page lives in a fixed layer outside the design area (z-50), so it sits above it.
const WEBVIEW_Z_INDEX = 51;

function Line({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <p>{children}</p>
      {action}
    </div>
  );
}

/**
 * The asking thread's own browser tab, live: the same page and session it has in its panel, never
 * a reload or a picture. Nothing here captures the page; the panel gets it back on close.
 */
export function LiveBrowserTab({
  thread,
  tabId,
}: {
  thread: ScopedThreadRef;
  /** The tab the turn worked in; null means the thread's active tab. */
  tabId: string | null;
}) {
  usePreviewSession(thread);
  const state = useThreadPreviewState(thread);
  const navigate = useNavigate();
  const id = tabId ?? state.activeTabId;
  const snapshot = id === null ? null : (state.sessions[id] ?? null);
  const native = useRendersServerTabNatively(thread.environmentId, snapshot);
  const openThread = (
    <Button
      variant="outline"
      size="sm-touch"
      onClick={() => {
        useRightPanelStore.getState().openBrowser(thread, snapshot?.tabId ?? null);
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(thread) });
      }}
    >
      <T>Open the thread's browser</T>
    </Button>
  );

  if (!snapshot) {
    return state.listLoaded ? (
      <Line action={openThread}>
        <T>The browser tab for this question is closed.</T>
      </Line>
    ) : (
      <Line>
        <T>Opening the browser…</T>
      </Line>
    );
  }
  if (snapshot.runtime === "server" && !native) {
    return (
      <ServerBrowserSurface
        environmentId={thread.environmentId}
        threadId={thread.threadId}
        tabId={snapshot.tabId}
        visible
        controlPosition="bottom"
        className="absolute inset-0 size-full"
      />
    );
  }
  if (!previewBridge) {
    return (
      <Line>
        <T>This tab is open in the T3 Code desktop app. Type in it there.</T>
      </Line>
    );
  }
  const runtimeTabId = previewRuntimeTabId(thread, state.serverEpoch, snapshot.tabId);
  const desktop = state.desktopByTabId[snapshot.tabId] ?? null;
  const failed = snapshot.navStatus._tag === "LoadFailed" ? snapshot.navStatus : null;
  return (
    <>
      <BrowserSurfaceSlot
        tabId={runtimeTabId}
        visible={Boolean(desktop?.hasWebContents) && !failed}
        zIndex={WEBVIEW_Z_INDEX}
        borrow
        className="absolute inset-0"
      />
      {failed ? (
        <div className="absolute inset-0 overflow-auto">
          <PreviewUnreachable
            url={failed.url}
            code={failed.code}
            description={failed.description}
            onReload={() => void previewBridge?.refresh(runtimeTabId)}
          />
        </div>
      ) : !desktop?.hasWebContents ? (
        <Line>
          <T>Opening the browser…</T>
        </Line>
      ) : null}
    </>
  );
}
