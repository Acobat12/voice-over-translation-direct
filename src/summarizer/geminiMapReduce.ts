import { AI_CONFIG, checkAbort } from "./aiPipeline";
// Conservative UTF-8 byte budget, not an exact Gemini tokenizer or verified RPC limit.
// Leave room for instructions and generated text within the assumed 32k context.
export const GEMINI_INPUT_BUDGET = AI_CONFIG.gemini.inputBytes;
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;

export function splitGeminiMaterial(
  text: string,
  budget = GEMINI_INPUT_BUDGET,
  measure = size,
): string[] {
  if (budget < 16) throw new Error("Invalid input budget");
  if (measure(text) <= budget) return text ? [text] : [];
  const chunks: string[] = [];
  let current = "",
    bytes = 0;
  // Preserve every character, prefer whitespace boundaries, never split surrogate pairs.
  for (const word of text.match(/\S+|\s+/gu) ?? []) {
    const n = measure(word);
    if (bytes + n > budget && current) {
      chunks.push(current);
      current = "";
      bytes = 0;
    }
    if (n <= budget) {
      current += word;
      bytes += n;
      continue;
    }
    for (const char of word) {
      const b = measure(char);
      if (bytes + b > budget) {
        chunks.push(current);
        current = "";
        bytes = 0;
      }
      current += char;
      bytes += b;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function mapReduceGemini(
  text: string,
  generate: (material: string, stage: "map" | "final") => Promise<string>,
  signal?: AbortSignal,
  aliceBudget?: number,
): Promise<string> {
  const check = () => checkAbort(signal);
  const request = async (material: string, stage: "map" | "final") => {
    check();
    const result = (await generate(material, stage)).trim();
    check();
    if (!result) throw new Error("Empty AI response");
    return result;
  };
  if (!text.trim()) return "";
  const budget = aliceBudget ?? GEMINI_INPUT_BUDGET;
  const measure = aliceBudget ? (value: string) => value.length : size;
  // Reserve space for the fragment label and overlap context.
  const parts = splitGeminiMaterial(text, budget - 1024, measure);
  if (parts.length === 1) return request(parts[0], "final");
  // Sequential requests avoid concurrent bursts on the unverified web transport.
  let notes: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const previous = i
      ? Array.from(parts[i - 1])
          .slice(-200)
          .join("")
      : "";
    notes.push(
      await request(
        `Часть ${i + 1}/${parts.length}.\nКонтекст предыдущей части (не повторять): ${previous}\nМатериал:\n${parts[i]}`,
        "map",
      ),
    );
  }
  const combine = (items: string[]) =>
    items.map((item, i) => `Фрагмент ${i + 1}:\n${item}`).join("\n\n");
  // Hierarchical reduction if intermediate notes themselves exceed the budget.
  for (let depth = 0; measure(combine(notes)) > budget; depth++) {
    if (depth >= 4) throw new Error("AI reduction did not converge");
    const material = combine(notes);
    const next: string[] = [];
    for (const part of splitGeminiMaterial(material, budget, measure))
      next.push(await request(part, "map"));
    if (measure(combine(next)) >= measure(material))
      throw new Error("AI reduction did not shrink");
    notes = next;
  }
  return request(combine(notes), "final");
}
