/** Captured by the call host. A model can supply only an action. */
export interface CallOrigin {
  readonly callId: string;
  readonly environmentId: string;
  readonly anchorThreadId: string;
  readonly groupId: string | null;
  readonly scope: "everything" | "local";
}

export interface VoiceActionRequest {
  readonly requestId: string;
  readonly origin: CallOrigin;
  readonly action: { readonly kind: "status"; readonly threadId: string };
}

export interface VoiceActionReceipt {
  readonly requestId: string;
  readonly callId: string;
  readonly state: "accepted" | "running" | "failed" | "cancelled" | "waiting" | "complete";
  readonly threadId?: string;
  readonly summary?: string;
}

export interface VoiceActionPort {
  submit(request: VoiceActionRequest, signal: AbortSignal): Promise<VoiceActionReceipt>;
  subscribe(listener: (receipt: VoiceActionReceipt) => void): () => void;
}
