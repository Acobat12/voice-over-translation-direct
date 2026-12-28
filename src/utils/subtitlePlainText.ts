/** Remove caption markup for plain-text consumers only; not an HTML sanitizer. */
export function stripCaptionMarkup(value: string, replacement = ""): string {
  const parts: string[] = [];
  let start = 0;
  let open = -1;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "<" && open === -1) open = i;
    else if (value[i] === ">" && open !== -1) {
      parts.push(value.slice(start, open), replacement);
      start = i + 1;
      open = -1;
    }
  }
  parts.push(value.slice(start));
  return parts.join("");
}
