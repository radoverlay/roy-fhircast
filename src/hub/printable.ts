/**
 * A line that holds strings a peer chose, made safe to print.
 * Control and format characters go, so that a name cannot start a line of its own, move the
 * cursor or reverse the text, and a long line is cut.
 */
export function printable(line: string, limit = 300) {
  const clean = line.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
  return clean.length > limit ? `${clean.slice(0, limit)}...` : clean;
}
