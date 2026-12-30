/**
 * The error for a ZIP file that can't be read. On its own, so that catching
 * it does not load the reader.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

export class ZipError extends Error {}
