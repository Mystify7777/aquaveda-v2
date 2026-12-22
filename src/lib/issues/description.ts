/**
 * When is an Issue description "long" (#334, plan #320 §9)?
 *
 * Decided on the SERVER, deterministically, from the text alone, so the page
 * renders the same HTML for everyone with no client measurement, no layout
 * shift and no script. It is an ESTIMATE of wrapped lines (each `\n`-separated
 * line takes ceil(length / ESTIMATED_CHARS_PER_LINE) lines, blank lines count
 * as one): "approximately 12 lines", not a pixel guarantee. Trade-off, accepted:
 * very narrow screens wrap more than estimated (a borderline text is simply not
 * clamped there), very wide ones wrap less (a borderline text gets a toggle that
 * reveals little). Measuring would need client JS and would shift the layout.
 */
export const DESCRIPTION_CLAMP_LINES = 12;
export const ESTIMATED_CHARS_PER_LINE = 80;

export function estimateWrappedLines(text: string): number {
  return text
    .split(/\r?\n/)
    .reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / ESTIMATED_CHARS_PER_LINE)), 0);
}

export function isLongDescription(text: unknown): boolean {
  return typeof text === "string" && estimateWrappedLines(text) > DESCRIPTION_CLAMP_LINES;
}
