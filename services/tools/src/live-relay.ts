/**
 * Relays one Gemini Live session between the Mac and Google. The Worker opens the Google side itself, so the Mac never
 * holds a Gemini credential and the session's length is counted here, never from a number the Mac sends (S3).
 * A Live minute is a minute of microphone audio sent to Gemini: an open but idle session costs nothing.
 * No audio is stored: each message is passed on as it arrives
 */

/** The part of a Workers WebSocket the relay uses, so the relay runs against fakes in tests */
export type RelaySocket = {
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number; reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
};

/** Sent to the Mac when the session reaches its limit; the Mac then stops instead of reconnecting */
export const LIMIT_CLOSE_CODE = 4402;
/** Sent to the Mac when it sends anything but audio or a tool reply (a setup, a text turn) */
export const POLICY_CLOSE_CODE = 1008;
/** 16-bit mono PCM at 16 kHz, as the Mac sends it */
const MIC_BYTES_PER_SECOND = 32_000;
const MIC_MIME_TYPE = "audio/pcm;rate=16000";

export type LiveMeter = {
  micSeconds: number;
  /** Gemini's own token counts by modality, summed over the session's `usageMetadata` messages ("token" is redacted in logs) */
  usageByModality: Record<string, number>;
  closedBy: "mac" | "google" | "limit" | "policy";
};

export function startLiveRelay(options: {
  mac: RelaySocket;
  google: RelaySocket;
  /** The first message to Google; the prompt and tools are locked in the token, so it names only the model */
  setup: string;
  /** The first message to the Mac: the session's fence nonce, which its tool calls send back */
  session: string;
  limitSeconds: number;
  onEnd: (meter: LiveMeter) => void;
}): void {
  const { mac, google } = options;
  const meter: LiveMeter = { micSeconds: 0, usageByModality: {}, closedBy: "mac" };
  let hasEnded = false;

  const end = (closedBy: LiveMeter["closedBy"], macCode: number, reason: string) => {
    if (hasEnded) return;
    hasEnded = true;
    meter.closedBy = closedBy;
    // Before the Mac sees the close: its reconnect must find the unspoken minutes already given back
    options.onEnd({ ...meter, micSeconds: Math.round(meter.micSeconds * 10) / 10 });
    closeQuietly(mac, macCode, reason);
    closeQuietly(google, 1000, "");
  };

  mac.addEventListener("message", ({ data }) => {
    if (hasEnded) return;
    const message = readMacMessage(data);
    if (message === null) return end("policy", POLICY_CLOSE_CODE, "phOS Live accepts audio and tool replies only");
    meter.micSeconds += message.micBytes / MIC_BYTES_PER_SECOND;
    google.send(message.text);
    if (meter.micSeconds >= options.limitSeconds) end("limit", LIMIT_CLOSE_CODE, "LIVE_LIMIT");
  });
  google.addEventListener("message", ({ data }) => {
    if (hasEnded) return;
    addUsage(meter.usageByModality, data);
    mac.send(data as string | ArrayBuffer);
  });
  mac.addEventListener("close", () => end("mac", 1000, ""));
  mac.addEventListener("error", () => end("mac", 1011, ""));
  // Google's close reason says why a setup was refused (model, quota); it never holds the token or audio
  google.addEventListener("close", ({ code, reason }) => end("google", sendableCode(code), reason.slice(0, 120)));
  google.addEventListener("error", () => end("google", 1011, "Gemini Live closed"));

  mac.send(options.session);
  google.send(options.setup);
}

/**
 * Only what the Mac sends reaches Google: 16 kHz PCM audio, the end of the audio stream and tool replies. The setup is the
 * Worker's, so the Mac cannot change the model, and any other input (text, video, the older `mediaChunks`) would be
 * billed by Google without being counted, so it closes the session
 */
function readMacMessage(data: unknown): { text: string; micBytes: number } | null {
  if (typeof data !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isPlainObject(message) || Object.keys(message).length !== 1) return null;
  if (isPlainObject(message.toolResponse)) return { text: data, micBytes: 0 };
  const input = message.realtimeInput;
  if (!isPlainObject(input) || Object.keys(input).length !== 1) return null;
  if (input.audioStreamEnd === true) return { text: data, micBytes: 0 };
  const audio = input.audio;
  if (!isPlainObject(audio) || audio.mimeType !== MIC_MIME_TYPE || typeof audio.data !== "string" || Object.keys(audio).length !== 2) return null;
  return { text: data, micBytes: base64Bytes(audio.data) };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64Bytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

type ModalityCount = { modality?: unknown; tokenCount?: unknown };

/** Google sends Live messages as text or binary JSON; only `usageMetadata` is read, everything else passes untouched */
function addUsage(counts: Record<string, number>, data: unknown): void {
  const text = typeof data === "string" ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : "";
  if (!text.includes("usageMetadata")) return;
  let usage: { promptTokensDetails?: ModalityCount[]; responseTokensDetails?: ModalityCount[] } | undefined;
  try {
    usage = (JSON.parse(text) as { usageMetadata?: typeof usage }).usageMetadata;
  } catch {
    return;
  }
  for (const [side, details] of [["in", usage?.promptTokensDetails], ["out", usage?.responseTokensDetails]] as const) {
    for (const { modality, tokenCount } of details ?? []) {
      if (typeof modality !== "string" || typeof tokenCount !== "number") continue;
      const key = `${side}${modality.charAt(0)}${modality.slice(1).toLowerCase()}`;
      counts[key] = (counts[key] ?? 0) + tokenCount;
    }
  }
}

/** 1005, 1006 and 1015 are reported by a socket, never sent on one */
function sendableCode(code: number): number {
  if (code === 1000 || (code >= 1001 && code <= 1014 && code !== 1005 && code !== 1006) || (code >= 3000 && code <= 4999)) return code;
  return 1011;
}

function closeQuietly(socket: RelaySocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed by the other end: nothing left to close
  }
}
