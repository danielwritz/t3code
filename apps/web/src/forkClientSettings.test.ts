import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createLocalApi } from "./localApi";

/** Behaves like the released desktop app: its own schema drops the keys this fork adds. */
function stubReleasedDesktop() {
  const items = new Map<string, string>();
  let saved: Partial<ClientSettings> | null = null;
  const localStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  vi.stubGlobal("window", {
    localStorage,
    desktopBridge: {
      getClientSettings: async () => saved,
      setClientSettings: async (settings: ClientSettings) => {
        const {
          duetWorkspaceEnabled: _duet,
          sidebarWorkingShelfGrouped: _grouped,
          sidebarActiveWaitAge: _waitAge,
          modelPickerUsageWeekly: _weekly,
          modelPickerUsageSession: _session,
          ...known
        } = settings;
        saved = known;
      },
    },
  });
  return items;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fork client settings on the released desktop app", () => {
  it("defaults Duet to off and keeps both choices when the desktop drops the field", async () => {
    const items = stubReleasedDesktop();
    expect(DEFAULT_CLIENT_SETTINGS.duetWorkspaceEnabled).toBe(false);
    for (const duetWorkspaceEnabled of [true, false]) {
      await createLocalApi().persistence.setClientSettings({
        ...DEFAULT_CLIENT_SETTINGS,
        duetWorkspaceEnabled,
      });
      expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
        duetWorkspaceEnabled,
      });
    }
    items.set(
      "t3code:fork-client-settings:v1",
      JSON.stringify({ sidebarWorkingShelfGrouped: true }),
    );
    expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
      duetWorkspaceEnabled: false,
      sidebarWorkingShelfGrouped: true,
    });
  });

  it("keeps the model picker usage choices across a reload", async () => {
    stubReleasedDesktop();
    await createLocalApi().persistence.setClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      wordWrap: !DEFAULT_CLIENT_SETTINGS.wordWrap,
      modelPickerUsageWeekly: false,
      modelPickerUsageSession: true,
    });

    expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
      wordWrap: !DEFAULT_CLIENT_SETTINGS.wordWrap,
      modelPickerUsageWeekly: false,
      modelPickerUsageSession: true,
    });
  });

  it("keeps the grouped threads in Working choice across a reload", async () => {
    stubReleasedDesktop();
    await createLocalApi().persistence.setClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarWorkingShelfGrouped: true,
    });

    expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
      sidebarWorkingShelfGrouped: true,
    });
  });

  it("keeps the wait age choice across a reload, and starts with it off", async () => {
    stubReleasedDesktop();
    expect(DEFAULT_CLIENT_SETTINGS.sidebarActiveWaitAge).toBe(false);
    await createLocalApi().persistence.setClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarActiveWaitAge: true,
    });
    expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
      sidebarActiveWaitAge: true,
    });

    await createLocalApi().persistence.setClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarActiveWaitAge: false,
    });
    expect(await createLocalApi().persistence.getClientSettings()).toMatchObject({
      sidebarActiveWaitAge: false,
    });
  });

  it("still loads the desktop settings when the fork's own copy is unreadable", async () => {
    const items = stubReleasedDesktop();
    const api = createLocalApi();
    await api.persistence.setClientSettings({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false });
    for (const key of items.keys()) items.set(key, "{broken");

    const settings = await api.persistence.getClientSettings();
    expect(settings?.wordWrap).toBe(false);
  });

  it("leaves a first run without saved settings alone", async () => {
    stubReleasedDesktop();
    expect(await createLocalApi().persistence.getClientSettings()).toBeNull();
  });
});
