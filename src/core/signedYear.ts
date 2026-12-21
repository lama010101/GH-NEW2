/**
 * Single user-visible signed-year formatter. Negative years use the ASCII
 * hyphen-minus already produced by String(number); year zero is unchanged.
 * With two arguments, formats the inclusive range from the earlier numeric
 * year to the later numeric year.
 */
export function formatSignedYear(start: number, end?: number): string {
  if (end === undefined) return String(start);
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  return `${lo} to ${hi}`;
}
