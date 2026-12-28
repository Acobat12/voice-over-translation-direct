import { downloadBlob } from "../utils/utils";

export const neuroDiagnosticsEnabled = false;
//typeof VOT_NEURO_DIAGNOSTICS !== "undefined" && VOT_NEURO_DIAGNOSTICS;

export type NeuroDiagnosticAction = "reduce" | "save";

export type NeuroDiagnosticView = {
  responses: number;
  reducing: boolean;
  message: string;
};

type Capture = {
  type: "video" | "text" | "reduce";
  elapsedMs: number;
  requests: number;
  inputChars?: number;
  body: string;
};

const captures = new Map<string, { entries: Capture[]; dropped: number }>();
const MAX_VIDEOS = 3;
const MAX_RESPONSES_PER_VIDEO = 64;

export function sanitizeNeuroResponse(body: unknown): string {
  return JSON.stringify(body, (key, value: unknown) => {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (
      /(?:authorization|authentication|auth(?:token|key|header|data|session|code|credential)|^auth$|cookie|^(?:http|request|response)?headers?$|secret|password|credential|signature|session|bearer|apikey|privatekey|accesskey|signingkey|(?:share|shared|sharing|signed)url|yaid|yandexuid|xsrf|csrf|jwt|hmac|^sid$|^uuid$|^sk$|^xyasummary)/.test(
        normalized,
      ) ||
      (normalized.includes("token") &&
        !(
          typeof value === "number" &&
          /^(?:max)?(?:input|output|prompt|completion|total)?tokens?(?:count|used|limit)?$/.test(
            normalized,
          )
        ))
    ) {
      return "[redacted]";
    }
    if (typeof value !== "string") return value;
    return value
      .replace(
        /\b(?:https?|wss?):\/\/[^\s<>"']+|\b(?:data|blob):[^\s<>"']+/giu,
        "[redacted URL]",
      )
      .replace(
        /\b(?:Bearer|Basic|OAuth|Api-Key)\s+\S+/giu,
        "[redacted credential]",
      )
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/gu, "[redacted token]")
      .replace(
        /\b(?:authorization|cookie|set-cookie|(?:session|access|refresh|csrf)[_-]?(?:token|id)|api[_-]?key)\s*[:=]\s*[^\r\n]*/giu,
        "[redacted credential]",
      );
  });
}

export function captureNeuroResponse(
  videoId: string,
  details: Omit<Capture, "body">,
  body: unknown,
): void {
  if (!neuroDiagnosticsEnabled) return;
  try {
    const sanitized = sanitizeNeuroResponse(body);
    const capturesForVideo = captures.get(videoId) ?? {
      entries: [],
      dropped: 0,
    };
    if (capturesForVideo.entries.length === MAX_RESPONSES_PER_VIDEO) {
      capturesForVideo.entries.shift();
      capturesForVideo.dropped++;
    }
    capturesForVideo.entries.push({ ...details, body: sanitized });
    captures.delete(videoId);
    captures.set(videoId, capturesForVideo);
    if (captures.size > MAX_VIDEOS) {
      const oldest = captures.keys().next().value;
      if (oldest !== undefined) captures.delete(oldest);
    }
  } catch {
    // Diagnostics must never interrupt the ordinary summarizer.
  }
}

export function countNeuroResponses(videoId: string): number {
  return captures.get(videoId)?.entries.length ?? 0;
}

export function getNeuroResponseReport(videoId: string): string | undefined {
  if (!neuroDiagnosticsEnabled) return;
  const captured = captures.get(videoId);
  if (!captured?.entries.length) return;
  const payload = {
    droppedResponses: captured.dropped,
    responses: captured.entries.map(({ body, ...details }) => ({
      ...details,
      response: JSON.parse(body),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export async function saveNeuroResponses(videoId: string): Promise<boolean> {
  const report = getNeuroResponseReport(videoId);
  if (!report) return false;
  return downloadBlob(
    new Blob([report], { type: "application/json" }),
    "vot-neuro-responses.json",
  );
}
