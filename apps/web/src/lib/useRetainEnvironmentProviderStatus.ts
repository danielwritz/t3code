import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { retainEnvironmentProviderStatus } from "./backgroundActivityReporter";

export function useRetainEnvironmentProviderStatus(
  environmentId: EnvironmentId | null | undefined,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the environment's background-scope lease until unmount
  useEffect(() => {
    if (!environmentId) return;
    return retainEnvironmentProviderStatus(environmentId);
  }, [environmentId]);
}
