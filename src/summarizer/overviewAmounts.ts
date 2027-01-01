const NUMBER = String.raw`(?:\d{1,3}(?:[\p{Zs}.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)`;
const SCALE = String.raw`(?:тыс\.?|тысяч(?:а|и|ей)?|thousands?|k|млн\.?|миллион(?:а|ов)?|millions?|млрд\.?|миллиард(?:а|ов)?|billions?)`;
const USD = String.raw`(?:USD|доллар(?:а|ов|ы)?(?:\s+США)?|(?:US\s+)?dollars?)`;
const DOLLAR_AMOUNT = new RegExp(
  String.raw`(?:\$\s*(${NUMBER})(?:\s*(${SCALE})(?!\p{L}))?|(?<![\p{L}\d.,])(${NUMBER})(?:\s*(${SCALE}))?\s*(?:${USD}|\$)(?!\p{L}))`,
  "giu",
);

function readDollarAmounts(
  text: string,
): Array<{ value: number; precision: number }> {
  const amounts = [];
  for (const match of text.matchAll(DOLLAR_AMOUNT)) {
    const raw = (match[1] || match[3]).replace(/\p{Zs}/gu, "");
    const scale = (match[2] || match[4] || "").toLowerCase();
    const multiplier = /^(млрд|миллиард|billion)/u.test(scale)
      ? 1_000_000_000
      : /^(млн|миллион|million)/u.test(scale)
        ? 1_000_000
        : scale
          ? 1_000
          : 1;
    const grouped = !scale || /[.,].*[.,]/u.test(raw);
    const normalized = (
      grouped ? raw.replace(/[.,](?=\d{3}(?:[.,]|$))/gu, "") : raw
    ).replace(",", ".");
    const value = Number(normalized) * multiplier;
    if (!Number.isFinite(value)) continue;
    const decimals = normalized.split(".")[1]?.length ?? 0;
    const precision = scale ? multiplier / 10 ** decimals / 2 : 0.005;
    amounts.push({ value, precision });
  }
  return amounts;
}

/** Unmatched numeric USD amounts in the overview need checking against the captions. */
export function findUnverifiedOverviewAmounts(
  overview: readonly string[],
  transcript: string,
): number[] {
  const source = readDollarAmounts(transcript);
  if (!source.length) return [];
  return overview.flatMap((thesis, index) =>
    readDollarAmounts(thesis).some((amount) =>
      source.every(
        (entry) => Math.abs(entry.value - amount.value) > amount.precision,
      ),
    )
      ? [index]
      : [],
  );
}
