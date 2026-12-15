// Fork-only: Settings → Voice → "Voice orbs": pick the default look of Thread Voice orbs, with a
// live animated preview. Saved on this device.
import { useGT } from "gt-react";
import { useState } from "react";

import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { SettingsRow, SettingsSearchTarget, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
import { OrbPalettePicker, OrbShapePicker } from "./VoiceOrbPickers";
import { ORB_GAP_PX, assignThreadOrbAppearance, type VoiceOrbState } from "./voiceOrbModel";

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

/** Three sample threads, so the preview shows how "auto" orbs stand apart from each other. */
const PREVIEW_THREADS = [
  { key: "preview-thread-1", seed: "preview-thread-1" },
  { key: "preview-thread-2", seed: "preview-thread-2" },
  { key: "preview-thread-3", seed: "preview-thread-3" },
] as const;

export function VoiceOrbAppearanceSettings() {
  const gt = useGT();
  const settings = useVoiceModeStore((s) => s.settings);
  const updateSettings = useVoiceModeStore((s) => s.updateSettings);
  const [mode, setMode] = useState<PreviewMode>("speaking");

  const threads = assignThreadOrbAppearance(PREVIEW_THREADS, {
    palette: settings.threadOrbPalette,
    shape: settings.threadOrbShape,
  });
  const customized =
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
      description={gt`The floating orbs for Thread Voice. Saved on this device.`}
      headerAction={
        customized ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            data-voice-orb-settings-reset
            onClick={() =>
              updateSettings({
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
          description={gt`Three sample thread orbs. The first wears the amber hexagon on Auto.`}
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
            style={{ gap: ORB_GAP_PX }}
            className="flex flex-wrap items-center justify-center py-3 max-sm:gap-4!"
          >
            {PREVIEW_THREADS.map(({ key }, index) => {
              const look = threads[key];
              if (!look) return null;
              return (
                <span
                  key={key}
                  className="flex flex-col items-center gap-1"
                  data-voice-orb-preview-item={key}
                >
                  <VoiceOrbGlyph
                    palette={look.palette}
                    shape={look.shape}
                    state={index === 0 ? PREVIEW_STATE[mode] : "idle"}
                    level={index === 0 ? PREVIEW_LEVEL[mode] : 0}
                  />
                  <span className="text-2xs text-muted-foreground">
                    {gt`Thread ${{ number: index + 1 }}`}
                  </span>
                </span>
              );
            })}
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Orb shape`}
          description={gt`"Auto" gives every thread its own shape. A thread's card can still pick its own.`}
        >
          <div className="pb-2">
            <OrbShapePicker
              label={gt`Orb shape`}
              value={settings.threadOrbShape}
              palette={settings.threadOrbPalette === "auto" ? null : settings.threadOrbPalette}
              allowAuto
              onChange={(value) => updateSettings({ threadOrbShape: value })}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={gt`Orb colour`}
          description={gt`"Auto" gives every thread its own colour.`}
        >
          <div className="pb-2">
            <OrbPalettePicker
              label={gt`Orb colour`}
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
