import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "~/hooks/useSettings";
import * as entities from "~/state/entities";
import * as everything from "../chat/duetEverything";
import { makeThreadFixture } from "~/test-fixtures";
import { joinableGroups } from "../ThreadGroupDialog";
import { useDuetTasksMenu } from "../chat/DuetTasksToggle";
import { useDuetTasksBack } from "../chat/DuetTasksContext";
import { DuetGroupNewThreadButton } from "./DuetGroupControls";
import { useDuetHideEverything } from "./DuetSidebar";
import * as localGroups from "./duetEmptyGroups.logic";

afterEach(() => {
  vi.restoreAllMocks();
  __resetClientSettingsPersistenceForTests();
});

describe("Duet workspace switch", () => {
  it("leaves normal threads visible without reading the Everything pointer or offering controls", () => {
    const threads = [makeThreadFixture()];
    const pointer = vi
      .spyOn(everything, "useEverythingThread")
      .mockReturnValue([
        { environmentId: threads[0]!.environmentId, threadId: threads[0]!.id },
        vi.fn(),
      ]);
    const destinations = vi.fn(() => []);
    function Probe() {
      expect(useDuetHideEverything(threads)).toBe(threads);
      expect(useDuetTasksMenu()).toEqual([]);
      expect(useDuetTasksBack()).toBeNull();
      return (
        <DuetGroupNewThreadButton
          outline={{ id: "group", group: { id: "group", name: "Group" } }}
          newThreadDestinations={destinations}
          onNewThread={vi.fn()}
        />
      );
    }
    expect(renderToStaticMarkup(<Probe />)).toBe("");
    expect(destinations).not.toHaveBeenCalled();
    expect(pointer).not.toHaveBeenCalled();
  });

  it("only reads and offers local groups when enabled", () => {
    const thread = makeThreadFixture();
    vi.spyOn(entities, "readEnvironmentThreadGroupsEnabled").mockReturnValue(true);
    vi.spyOn(entities, "readThreadShells").mockReturnValue([thread]);
    const group = { id: "empty", name: "Local" };
    const choices = vi.spyOn(localGroups, "emptyGroupChoices").mockReturnValue([group]);
    expect(joinableGroups([thread])).toEqual([]);
    expect(choices).not.toHaveBeenCalled();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, duetWorkspaceEnabled: true });
    expect(joinableGroups([thread])).toEqual([group]);
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    expect(joinableGroups([thread])).toEqual([]);
    expect(choices).toHaveBeenCalledOnce();
  });
});
