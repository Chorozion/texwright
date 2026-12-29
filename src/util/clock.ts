/**
 * The date a document is built, for \today, `date: today` and the PDF's creation date. With
 * SOURCE_DATE_EPOCH set (seconds since 1970) it is that moment, so the same input gives the same
 * bytes on any day. Does not time anything: limits and statistics read the real clock.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

function epochMs(): number | undefined {
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  return Number.isFinite(epoch) && epoch > 0 ? epoch * 1000 : undefined;
}

/** The moment of the build. */
export function buildDate(): Date {
  return new Date(epochMs() ?? Date.now());
}

/** The same for printing with the local getters (getDate, getHours). A fixed moment reads as UTC, so it prints alike in every time zone. */
export function printedDate(): Date {
  const ms = epochMs();
  if (ms === undefined) return new Date();
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}
