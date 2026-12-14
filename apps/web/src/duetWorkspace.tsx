import { createContext, use, type ReactNode } from "react";
import { useClientSettings } from "./hooks/useSettings";

const DuetWorkspace = createContext(false);

// One client setting read for the whole shell, including dialogs and pop-outs.
// Duet's data providers only mount inside the enabled branches.
export function DuetWorkspaceProvider({ children }: { children: ReactNode }) {
  const enabled = useClientSettings((s) => s.duetWorkspaceEnabled);
  return <DuetWorkspace value={enabled}>{children}</DuetWorkspace>;
}

export function useDuetWorkspace() {
  return use(DuetWorkspace);
}
