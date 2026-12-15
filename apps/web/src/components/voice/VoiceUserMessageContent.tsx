// Fork-only: a Direct Provider Audio voice turn shown as what was said. The prompt Voice Mode
// sends with the clip and the raw `voice-*.wav` name stay out of sight; the recording itself
// sits behind a small "Voice · 0:02" toggle, one click away.
import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, MicIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";

import type { ChatFileAttachment } from "../../types";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import {
  transcribeRecordedVoiceClip,
  type VoiceClipTranscribeInput,
} from "../../voice-mode/voiceClipTranscription";
import {
  formatVoiceClipDuration,
  isDirectAudioBoilerplateText,
  voiceClipDurationSeconds,
} from "../../voice-mode/voiceMessageFormat";
import {
  lookupVoiceTranscript,
  useVoiceTranscriptStore,
  type VoiceTranscriptKeys,
} from "../../voice-mode/voiceTranscriptStore";

export interface VoiceUserMessageDrivers {
  readonly transcribeClip: (input: VoiceClipTranscribeInput) => Promise<string>;
}

const DEFAULT_DRIVERS: VoiceUserMessageDrivers = {
  transcribeClip: transcribeRecordedVoiceClip,
};

function transcriptKeys(messageId: string, file: ChatFileAttachment): VoiceTranscriptKeys {
  return { messageId, attachmentId: file.id, attachmentName: file.name };
}

/**
 * Recognises a Direct Provider Audio voice turn: a lone voice clip sent with only Voice Mode's
 * prompt. Returns its transcript (null until there is one), or null for any other message.
 */
export function useDirectAudioVoiceMessage(input: {
  readonly messageId: string;
  readonly text: string;
  readonly audio: ReadonlyArray<ChatFileAttachment>;
  readonly eligible: boolean;
}): { readonly transcript: string | null } | null {
  const first = input.audio[0];
  const entry = useVoiceTranscriptStore((state) =>
    first ? lookupVoiceTranscript(state, transcriptKeys(input.messageId, first)) : undefined,
  );
  if (!first || !input.eligible || !isDirectAudioBoilerplateText(input.text)) return null;
  return { transcript: entry?.status === "ready" && entry.text ? entry.text : null };
}

function attachmentResource(file: ChatFileAttachment): AssetResource | undefined {
  return file.downloadable === false
    ? undefined
    : {
        _tag: "attachment",
        attachmentId: file.id,
        fileName: file.name,
        mimeType: file.mimeType,
        disposition: "inline",
      };
}

export function VoiceUserMessageContent(props: {
  readonly messageId: string;
  readonly files: ReadonlyArray<ChatFileAttachment>;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenFile?: ((file: ChatFileAttachment) => void) | undefined;
  readonly drivers?: Partial<VoiceUserMessageDrivers>;
}) {
  const gt = useGT();
  const file = props.files[0]!;
  const keys = transcriptKeys(props.messageId, file);
  const entry = useVoiceTranscriptStore((state) => lookupVoiceTranscript(state, keys));
  const [expanded, setExpanded] = useState(false);
  const durationSeconds = voiceClipDurationSeconds(file);
  const status = entry?.status === "ready" && !entry.text ? "unavailable" : entry?.status;
  const ready = status === "ready" && entry?.text ? entry.text : null;
  const pending = status === "pending";

  const players = props.files.map((clip) => (
    <InlineAudioPreview
      key={clip.id}
      name={clip.name}
      voiceDuration={voiceClipDurationSeconds(clip)}
      variant="bubble"
      environmentId={props.environmentId ?? undefined}
      resource={attachmentResource(clip)}
      {...(clip.previewUrl ? { src: clip.previewUrl } : {})}
      onOpen={
        clip.downloadable === false || !props.onOpenFile
          ? undefined
          : () => props.onOpenFile?.(clip)
      }
    />
  ));

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-voice-user-message={ready ? "ready" : (status ?? "missing")}
    >
      {ready ? (
        <p
          className="text-sm leading-relaxed whitespace-pre-wrap text-message-foreground [overflow-wrap:anywhere]"
          data-voice-transcript=""
          data-thread-find-text="true"
        >
          {ready}
        </p>
      ) : null}
      {pending ? (
        <p className="text-xs text-muted-foreground italic" data-voice-transcript-pending="">
          {gt`Transcribing voice note…`}
        </p>
      ) : null}
      {ready || pending ? (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            data-scroll-anchor-ignore
            data-voice-clip-toggle=""
            onClick={() => setExpanded((value) => !value)}
            className="-ms-1 inline-flex w-fit items-center gap-1 rounded-full px-1 py-0.5 text-xs text-muted-foreground hover:text-message-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <MicIcon aria-hidden className="size-3" />
            {durationSeconds === null
              ? gt`Voice`
              : gt`Voice · ${{ duration: formatVoiceClipDuration(durationSeconds) }}`}
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 transition-transform", expanded && "rotate-180")}
            />
          </button>
          {expanded ? <div className="flex max-w-full flex-col gap-1">{players}</div> : null}
        </>
      ) : (
        <>
          <div className="flex max-w-full flex-col gap-1">{players}</div>
          <TranscribeClipButton
            file={file}
            keys={keys}
            environmentId={props.environmentId}
            drivers={props.drivers}
          />
        </>
      )}
    </div>
  );
}

/** One quiet click to transcribe a clip that has no words yet. */
function TranscribeClipButton(props: {
  readonly file: ChatFileAttachment;
  readonly keys: VoiceTranscriptKeys;
  readonly environmentId: EnvironmentId | null;
  readonly drivers: Partial<VoiceUserMessageDrivers> | undefined;
}) {
  const gt = useGT();
  const [requested, setRequested] = useState(false);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const knownSrc = props.file.previewUrl ?? null;
  const resource = attachmentResource(props.file) ?? null;
  // Only look the clip's URL up once the user asks for words. A new revision after a failed
  // lookup makes the asset atom ask again instead of returning the cached failure.
  const lookup = requested && knownSrc === null;
  const asset = useAssetUrlState(
    lookup ? props.environmentId : null,
    lookup ? resource : null,
    lookupAttempt === 0 ? undefined : String(lookupAttempt),
  );
  const resolvedUrl = lookup && asset._tag === "Success" ? asset.url : null;
  const lookupFailed = lookup && asset._tag === "Failure" && asset.waiting !== true;

  const start = (url: string) => {
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    const drivers = { ...DEFAULT_DRIVERS, ...props.drivers };
    const settle = (text: string | null) => {
      if (abort.signal.aborted) return;
      abortRef.current = null;
      setRunning(false);
      setRequested(false);
      const store = useVoiceTranscriptStore.getState();
      if (text?.trim()) {
        store.setReadyTranscript(props.keys, text);
      } else {
        setFailed(true);
        store.setUnavailableTranscript(props.keys);
      }
    };
    void drivers
      .transcribeClip({ url, environmentId: props.environmentId, signal: abort.signal })
      .then(settle, () => settle(null));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the download and transcription once the clip's asset URL resolves after the user clicks Transcribe
  useEffect(() => {
    if (resolvedUrl === null || abortRef.current !== null) return;
    start(resolvedUrl);
  }, [resolvedUrl, start]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops an in-flight transcription when the row unmounts
  useEffect(() => () => abortRef.current?.abort(), []);

  const busy = running && !lookupFailed;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      <button
        type="button"
        disabled={busy || props.file.downloadable === false}
        data-voice-transcribe=""
        onClick={() => {
          setFailed(false);
          setRunning(true);
          if (knownSrc !== null) start(knownSrc);
          else if (lookupFailed) setLookupAttempt((attempt) => attempt + 1);
          else setRequested(true);
        }}
        className="-ms-1 rounded-full px-1 py-0.5 hover:text-message-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-70"
      >
        {busy ? gt`Transcribing…` : gt`Transcribe`}
      </button>
      {failed || lookupFailed ? (
        <span data-voice-transcribe-failed="">
          {gt`No speech-to-text is ready. Set one up in Settings → Voice.`}
        </span>
      ) : null}
    </div>
  );
}
