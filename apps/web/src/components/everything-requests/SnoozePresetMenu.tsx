import type { EnvironmentId } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { useState } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

/** T3's Snooze menu: its presets, Indefinitely and Custom…, the same for threads and cards. */
export function SnoozePresetMenu({
  environmentId,
  onSnooze,
}: {
  readonly environmentId: EnvironmentId;
  readonly onSnooze: (snoozedUntil: string) => void;
}) {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) {
          setPresets(resolveSnoozePresets(new Date(), timestampFormat, environmentId, m));
        }
      }}
    >
      <MenuTrigger render={<InlineButton tone="muted" />}>
        <T>Snooze</T>
      </MenuTrigger>
      <MenuPopup align="end">
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={() => {
              const choice = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                environmentId,
                m,
              );
              if (choice) onSnooze(choice.snoozedUntil);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async () => {
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice.snoozedUntil);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
