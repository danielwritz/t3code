import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EditorId,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

import { loopbackWebPort, useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { assetEnvironment } from "~/state/assets";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, readPreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { toastManager } from "../ui/toast";
import { classifyCardLink, openCardFileLink, type DesignCardLink } from "./designArea.logic";

const NO_EDITORS: ReadonlyArray<EditorId> = [];

export function CardLinks({
  links,
  environmentId,
  thread,
  className,
  linkClassName,
  onOpenFileLink,
}: {
  readonly links: ReadonlyArray<DesignCardLink>;
  readonly environmentId: EnvironmentId;
  readonly thread: ScopedThreadRef | null;
  readonly className?: string | undefined;
  readonly linkClassName?: string | undefined;
  /** Test seam for `file:` link activation without `vi.mock`. */
  readonly onOpenFileLink?: ((path: string) => Promise<boolean>) | undefined;
}) {
  const gt = useGT();
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const rawEditors = serverConfig?.availableEditors ?? NO_EDITORS;
  // Never fall back to file-manager for a file link unless the server can reveal instead of launching.
  const availableEditors =
    serverConfig?.shellRevealInFileManager === true
      ? rawEditors
      : rawEditors.filter((editor) => editor !== "file-manager");
  const openInPreferredEditor = useOpenInPreferredEditor(environmentId, availableEditors);

  const items = links.flatMap((link) => {
    const classified = classifyCardLink(link.url);
    return classified.kind === "blocked" ? [] : [{ link, classified }];
  });
  if (items.length === 0) return null;

  const showLocalFileError = (path: string) => {
    toastManager.add({
      type: "error",
      title: gt`This link is a local file T3 can't open here.`,
      description: path,
    });
  };

  const handleFileLink = async (path: string) => {
    if (onOpenFileLink) {
      const opened = await onOpenFileLink(path);
      if (!opened) showLocalFileError(path);
      return;
    }
    const canOperate =
      availableEditors.length > 0 &&
      readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
    const outcome = await openCardFileLink(path, {
      httpBaseUrl: readPreparedConnection(environmentId)?.httpBaseUrl ?? null,
      thread,
      createAssetUrl: async (resource) => {
        const result = await createAssetUrl({ environmentId, input: { resource } });
        if (result._tag === "Success") return { _tag: "Success", value: result.value };
        if (isAtomCommandInterrupted(result)) return { _tag: "Interrupted" };
        return { _tag: "Failure", cause: result.cause };
      },
      openInBrowser: openInSystemBrowser,
      openInEditor: canOperate
        ? async (targetPath) => {
            const result = await openInPreferredEditor(targetPath);
            return result._tag === "Success" || isAtomCommandInterrupted(result);
          }
        : null,
    });
    if (outcome === "unsupported") {
      showLocalFileError(path);
    }
  };

  return (
    <div
      data-design-card-links
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-1", className)}
    >
      {items.map(({ link, classified }) => (
        <a
          key={`${link.label}\u0000${link.url}`}
          href={classified.kind === "web" ? classified.url : link.url}
          target={classified.kind === "web" ? "_blank" : undefined}
          rel={classified.kind === "web" ? "noopener noreferrer" : undefined}
          className={cn(
            "inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline",
            linkClassName,
          )}
          onClick={(event) => {
            if (classified.kind === "file") {
              event.preventDefault();
              event.stopPropagation();
              void handleFileLink(classified.path);
              return;
            }
            if ((isElectron && event.altKey) || loopbackWebPort(classified.url) !== null) {
              event.preventDefault();
              event.stopPropagation();
              void openInSystemBrowser(classified.url).catch(() => undefined);
            }
          }}
        >
          <span>{link.label}</span>
          <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
        </a>
      ))}
    </div>
  );
}
