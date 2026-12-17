// Fork-only (#47): the one switch and the one delete for call recordings, in Voice settings.
import { part, plural, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { useVoiceModeStore } from "../voiceModeStore";
import { deleteRecordings, isDesktopWindow, stopRecording } from "./evaluation";
import { keepStorage, recordingUsage } from "./recordingStore";

/** How long the second press of Delete stays armed. */
const CONFIRM_MS = 4_000;

export function CallRecordingSetting() {
  const gt = useGT();
  const available = isDesktopWindow();
  const recordCalls = useVoiceModeStore((s) => s.settings.recordCalls);
  const updateSettings = useVoiceModeStore((s) => s.updateSettings);
  const [usage, setUsage] = useState<{ calls: number; bytes: number } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the size from the recording store's worker
  useEffect(() => {
    if (!available) return;
    let live = true;
    void recordingUsage().then((next) => {
      if (live) setUsage(next);
    });
    return () => {
      live = false;
    };
  }, [available]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer disarms an unanswered first press
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const remove = async () => {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setDeleting(true);
    await deleteRecordings();
    setUsage(await recordingUsage());
    setDeleting(false);
  };

  const calls = usage?.calls ?? 0;
  return (
    <div className="grid gap-1.5" data-voice-call-recording>
      <label className="flex cursor-pointer items-center justify-between gap-2 text-foreground">
        <span className="grid min-w-0 gap-0.5 leading-snug">
          <span>{gt`Record calls on this PC`}</span>
          <span className="text-muted-foreground">
            {available
              ? gt`Keeps your voice, the words and the timings of each call in this app's own storage, so a local agent can explain faults. Nothing is uploaded. Kept 14 days, up to 3 GB.`
              : gt`Only in the T3 Code desktop app.`}
          </span>
        </span>
        <Switch
          checked={recordCalls && available}
          disabled={!available}
          onCheckedChange={(checked) => {
            // Turning it on is the user's consent: only their own press counts.
            if (checked && !navigator.userActivation?.isActive) return;
            updateSettings({ recordCalls: checked });
            if (checked) void keepStorage();
            else stopRecording();
          }}
        />
      </label>
      {available && (recordCalls || calls > 0) ? (
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-muted-foreground">
            {usage
              ? gt`${plural({ calls }, { one: part`${{ calls }} call saved`, other: part`${{ calls }} calls saved` })}, ${{ size: `${Math.ceil(usage.bytes / 1e6)} MB` }}`
              : gt`Nothing saved yet`}
          </span>
          <Button
            type="button"
            size="micro"
            variant="destructive-outline"
            disabled={deleting || calls === 0}
            onClick={() => void remove()}
          >
            {confirming
              ? gt`${plural({ calls }, { one: part`Delete ${{ calls }} call?`, other: part`Delete ${{ calls }} calls?` })}`
              : gt`Delete all recordings`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
