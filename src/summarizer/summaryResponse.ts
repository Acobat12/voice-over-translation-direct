function tryParseObject(candidate: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(candidate);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractBalancedJsonObject(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }
  return null;
}

export function readJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const strippedOuter = trimmed
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  const direct = tryParseObject(strippedOuter);
  if (direct) return direct;

  // Handle conversational prefixes/suffixes returned by Gemini Web or Alice around ```json ... ```
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  if (fencedMatch?.[1]) {
    const fromFence = tryParseObject(fencedMatch[1].trim());
    if (fromFence) return fromFence;
  }

  const balanced = extractBalancedJsonObject(trimmed);
  if (balanced) {
    const fromBalanced = tryParseObject(balanced);
    if (fromBalanced) return fromBalanced;
  }

  return null;
}

export function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function readList(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.map(readText).filter(Boolean))]
    : [];
}
