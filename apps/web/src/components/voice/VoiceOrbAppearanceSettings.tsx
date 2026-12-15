// Fork-only: Settings → Voice → "Voice orbs": pick the Call Desk orb's shape and colour, and the
// default look of Thread Voice orbs, with a live animated preview. Saved on this device.
import { useGT } from "gt-react";
import { useState } from "react";

import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { SettingsRow, SettingsSearchTarget, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
import { OrbPalettePicker, OrbShapePicker } from "./VoiceOrbPickers";
import {
  DEFAULT_CALL_DESK_ORB_PALETTE,
  DEFAULT_CALL_DESK_ORB_SHAPE,
  assignThreadOrbAppearance,
  type VoiceOrbState,
} from "./voiceOrbModel";

type PreviewMode = "idle" | "listening" | "speaking";

const PREVIEW_STATE: Readonly<Record<PreviewMode, VoiceOrbState>> = {
  idle: "idle",
  listening: "user-speaking",
  speaking: "speaking",
};

const PREVIEW_LEVEL: Readonly<Record<PreviewMode, number>> = {
  idle: 0,
  listening: 0.55,
  speaking: 0.6,
};

/** Two sample threads, so the preview shows how "auto" orbs stand apart from the Call Desk. */
const PREVIEW_THREADS = [
  { key: "preview-thread-1", seed: "preview-thread-1" },
  { key: "preview-thread-2", seed: "preview-thread-2" },
] as const;

export function VoiceOrbAppearanceSettings() {
  const gt = useGT();
  const settings = useVoiceModeStore((s) => s.settings);
  const updateSettings = useVoiceModeStore((s) => s.updateSettings);
  const [mode, setMode] = useState<PreviewMode>("speaking");

  const callDesk = { palette: settings.callDeskOrbPalette, shape: settings.callDeskOrbShape };
  const threads = assignThreadOrbAppearance(PREVIEW_THREADS, {
    callDesk,
    palette: settings.threadOrbPalette,
    shape: settings.threadOrbShape,
  });
  const customized =
    settings.callDeskOrbPalette !== DEFAULT_CALL_DESK_ORB_PALETTE ||
    settings.callDeskOrbShape !== DEFAULT_CALL_DESK_ORB_SHAPE ||
    settings.threadOrbPalette !== "auto" ||
    settings.threadOrbShape !== "auto" ||
    Object.keys(settings.perThreadOrb).length > 0;
  const previewLabels: Readonly<Record<PreviewMode, string>> = {
    idle: gt`Idle`,
    listening: gt`Listening`,
    speaking: gt`Speaking`,
  };

  return (
    <SettingsSection
      id="voice-orbs-section"
      title={gt`Voice orbs`}
      description={gt`The floating orbs for Call Desk and Thread Voice. Saved on this device.`}
      headerAction={
        customized ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            data-voice-orb-settings-reset
            onClick={() =>
              updateSettings({
                callDeskOrbPalette: DEFAULT_CALL_DESK_ORB_PALETTE,
                callDeskOrbShape: DEFAULT_CALL_DESK_ORB_SHAPE,
                threadOrbPalette: "auto",
                threadOrbShape: "auto",
                perThreadOrb: {},
              })
            }
          >
            {gt`Reset orbs`}
          </Button>
        ) : null
      }
    >
      <SettingsSearchTarget id="voice-orbs">
        <SettingsRow
          title={gt({ context: "noun, a live sample of the orbs" })`Preview`}
          description={gt`Call Desk first, then two sample thread orbs.`}
          control={
            <ToggleGroup
              aria-label={gt`Preview state`}
              value={[mode]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "idle" || value === "listening" || value === "speaking") {
                  setMode(value);
                }
              }}
            >
              {(["idle", "listening", "speaking"] as const).map((value) => (
                <ToggleGroupItem key={value} value={value}>
                  {previewLabels[value]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        >
          <div
            data-voice-orb-preview
            className="flex flex-wrap items-center justify-center gap-7 py-3 max-sm:gap-4"
          >
            <span
              className="flex flex-col items-center gap-1"
              data-voice-orb-preview-item="call-desk"
            >
              <VoiceOrbGlyph
                palette={callDesk.palette}
                shape={callDesk.shape}
                state={PREVIEW_STATE[mode]}
                level={PREVIEW_LEVEL[mode]}
              />
              <span className="text-2xs text-muted-foreground">{gt`Call Desk`}</span>
            </span>
            {PREVIEW_THREADS.map(({ key }, index) => {
              const look = threads[key];
              if (!look) return null;
              return (
                <span
                  key={key}
                  className="flex flex-col items-center gap-1"
                  data-voice-orb-preview-item={key}
                >
                  <VoiceOrbGlyph palette={look.palette} shape={look.shape} state="idle" />
                  <span className="text-2xs text-muted-foreground">
                    {gt`Thread ${{ number: index + 1 }}`}
                  </span>
                </span>
              );
            })}
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Call Desk shape`}
          description={gt`The silhouette of the Call Desk orb.`}
        >
          <div className="pb-2">
            <OrbShapePicker
              label={gt`Call Desk shape`}
              value={settings.callDeskOrbShape}
              palette={settings.callDeskOrbPalette}
              onChange={(value) => {
                if (value !== "auto") updateSettings({ callDeskOrbShape: value });
              }}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Call Desk colour`}
          description={gt`Thread orbs on "Auto" skip this colour so the Call Desk stands apart.`}
        >
          <div className="pb-2">
            <OrbPalettePicker
              label={gt`Call Desk colour`}
              value={settings.callDeskOrbPalette}
              shape={settings.callDeskOrbShape}
              onChange={(value) => {
                if (value !== "auto") updateSettings({ callDeskOrbPalette: value });
              }}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Thread voice shape`}
          description={gt`"Auto" gives every thread its own shape. A thread's card can still pick its own.`}
        >
          <div className="pb-2">
            <OrbShapePicker
              label={gt`Thread voice shape`}
              value={settings.threadOrbShape}
              palette={settings.threadOrbPalette === "auto" ? null : settings.threadOrbPalette}
              allowAuto
              onChange={(value) => updateSettings({ threadOrbShape: value })}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Thread voice colour`}
          description={gt`"Auto" gives every thread its own colour.`}
        >
          <div className="pb-2">
            <OrbPalettePicker
              label={gt`Thread voice colour`}
              value={settings.threadOrbPalette}
              shape={settings.threadOrbShape === "auto" ? null : settings.threadOrbShape}
              allowAuto
              onChange={(value) => updateSettings({ threadOrbPalette: value })}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Spoken acknowledgments`}
          description={gt`Plays a short "got it" before Voice Mode starts a task.`}
          control={
            <Switch
              aria-label={gt`Spoken acknowledgments`}
              checked={settings.spokenAcknowledgments}
              onCheckedChange={(checked) => updateSettings({ spokenAcknowledgments: checked })}
            />
          }
        />
      </SettingsSearchTarget>
    </SettingsSection>
  );
}
