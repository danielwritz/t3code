// Fork-only: draws the Assistant debugger into its own window. Mounted with the dock, not the
// Voice Card, so the window stays open while the card is closed.
import { useEffect } from "react";
import { createPortal } from "react-dom";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import type {
  ScreenSightV2ControlAction,
  ScreenSightV2ControlResponse,
  ScreenSightV2DebugResponse,
} from "../../voice-mode/screenSight/screenSightBridge";
import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { AssistantDebuggerPanel } from "./AssistantDebuggerPanel";
import {
  closeAssistantDebuggerWindow,
  setAssistantDebuggerInline,
  useAssistantDebuggerStore,
} from "./assistantDebuggerWindow";

export function AssistantDebuggerWindowHost(props: {
  readonly screenSightControl?: (
    action: ScreenSightV2ControlAction,
  ) => Promise<ScreenSightV2ControlResponse | null>;
  readonly screenSightDebug?: () => Promise<ScreenSightV2DebugResponse | null>;
}) {
  const popout = useAssistantDebuggerStore((s) => s.popout);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window when the dock that draws it unmounts
  useEffect(() => closeAssistantDebuggerWindow, []);
  if (!popout) return null;
  return createPortal(
    <OwnerWindowContext value={popout.window}>
      <PortalContainerContext value={popout.popups}>
        <SharedTooltipProvider>
          <AssistantDebuggerPanel
            mode="window"
            onClose={closeAssistantDebuggerWindow}
            onDock={() => {
              closeAssistantDebuggerWindow();
              setAssistantDebuggerInline(true);
              void window.desktopBridge?.revealWindow();
            }}
            {...(props.screenSightDebug ? { fetchDebug: props.screenSightDebug } : {})}
            {...(props.screenSightControl ? { sendControl: props.screenSightControl } : {})}
          />
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    popout.content,
  );
}
