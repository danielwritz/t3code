// Fork-only: what each Direct Provider Audio clip said, kept on this device so the timeline can
// show the words instead of the prompt boilerplate. Entries are found by message id, attachment
// id or attachment file name, because the projection that renders a row may only carry some of
// them (an optimistic row, a reconnect, or a history page).
import { create } from "zustand";

export type VoiceTranscriptStatus = "pending" | "ready" | "unavailable";

export interface VoiceTranscriptEntry {
  readonly status: VoiceTranscriptStatus;
  readonly text?: string;
  readonly updatedAt: number;
}

export interface VoiceTranscriptKeys {
  readonly messageId?: string | null | undefined;
  readonly attachmentId?: string | null | undefined;
  readonly attachmentName?: string | null | undefined;
}

interface StoredVoiceTranscript extends VoiceTranscriptEntry {
  readonly keys: ReadonlyArray<string>;
}

export interface VoiceTranscriptState {
  /** Lookup key (`m:`, `a:` or `n:` prefixed) to entry. */
  readonly byKey: Readonly<Record<string, VoiceTranscriptEntry>>;
  setPendingTranscript: (keys: VoiceTranscriptKeys) => void;
  setReadyTranscript: (keys: VoiceTranscriptKeys, text: string) => void;
  setUnavailableTranscript: (keys: VoiceTranscriptKeys) => void;
  resetForTests: () => void;
}

export const VOICE_TRANSCRIPT_STORAGE_KEY = "t3code:voice-transcripts:v1";
export const VOICE_TRANSCRIPT_LIMIT = 500;

function lookupKeys(keys: VoiceTranscriptKeys): string[] {
  const out: string[] = [];
  if (keys.messageId) out.push(`m:${keys.messageId}`);
  if (keys.attachmentId) out.push(`a:${keys.attachmentId}`);
  if (keys.attachmentName) out.push(`n:${keys.attachmentName}`);
  return out;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function isStoredEntry(value: unknown): value is StoredVoiceTranscript {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    (entry.status === "pending" || entry.status === "ready" || entry.status === "unavailable") &&
    typeof entry.updatedAt === "number" &&
    Array.isArray(entry.keys) &&
    entry.keys.every((key) => typeof key === "string") &&
    (entry.text === undefined || typeof entry.text === "string")
  );
}

function indexEntries(entries: ReadonlyArray<StoredVoiceTranscript>) {
  const byKey: Record<string, VoiceTranscriptEntry> = {};
  for (const entry of entries) {
    const value: VoiceTranscriptEntry = {
      status: entry.status,
      updatedAt: entry.updatedAt,
      ...(entry.text !== undefined ? { text: entry.text } : {}),
    };
    for (const key of entry.keys) byKey[key] = value;
  }
  return byKey;
}

function loadEntries(): StoredVoiceTranscript[] {
  try {
    const raw = storage()?.getItem(VOICE_TRANSCRIPT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // A clip still "pending" from a closed tab will never finish there.
    return parsed
      .filter(isStoredEntry)
      .map((entry): StoredVoiceTranscript =>
        entry.status === "pending" ? { ...entry, status: "unavailable" } : entry,
      )
      .slice(-VOICE_TRANSCRIPT_LIMIT);
  } catch {
    return [];
  }
}

function saveEntries(entries: ReadonlyArray<StoredVoiceTranscript>): void {
  try {
    storage()?.setItem(VOICE_TRANSCRIPT_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Quota or private browsing: the transcript still shows for this session.
  }
}

let entries: StoredVoiceTranscript[] = loadEntries();

export const useVoiceTranscriptStore = create<VoiceTranscriptState>((set) => {
  const write = (keys: VoiceTranscriptKeys, entry: VoiceTranscriptEntry) => {
    const ids = lookupKeys(keys);
    if (ids.length === 0) return;
    const merged = new Set(ids);
    // One clip is one entry: any entry sharing a key is replaced, keeping all its keys.
    const kept: StoredVoiceTranscript[] = [];
    for (const existing of entries) {
      if (existing.keys.some((key) => merged.has(key))) {
        for (const key of existing.keys) merged.add(key);
      } else {
        kept.push(existing);
      }
    }
    kept.push({ ...entry, keys: [...merged] });
    entries = kept.slice(-VOICE_TRANSCRIPT_LIMIT);
    saveEntries(entries);
    set({ byKey: indexEntries(entries) });
  };
  return {
    byKey: indexEntries(entries),
    setPendingTranscript: (keys) => write(keys, { status: "pending", updatedAt: Date.now() }),
    setReadyTranscript: (keys, text) =>
      write(
        keys,
        text.trim()
          ? { status: "ready", text: text.trim(), updatedAt: Date.now() }
          : { status: "unavailable", updatedAt: Date.now() },
      ),
    setUnavailableTranscript: (keys) =>
      write(keys, { status: "unavailable", updatedAt: Date.now() }),
    resetForTests: () => {
      entries = [];
      storage()?.removeItem(VOICE_TRANSCRIPT_STORAGE_KEY);
      set({ byKey: {} });
    },
  };
});

/** The entry for a clip, trying each key in turn. */
export function lookupVoiceTranscript(
  state: Pick<VoiceTranscriptState, "byKey">,
  keys: VoiceTranscriptKeys,
): VoiceTranscriptEntry | undefined {
  for (const key of lookupKeys(keys)) {
    const entry = state.byKey[key];
    if (entry) return entry;
  }
  return undefined;
}
