/**
 * A zip bomb guard for the spreadsheet parser. An .xlsx is a zip, and ExcelJS
 * inflates every part in memory: a 25 MB file can expand to gigabytes. Before
 * the parser sees the bytes, the zip's central directory (the table of
 * contents at its end) is read and its declared sizes summed; an archive over
 * the budget — or one that cannot be read, or uses ZIP64 — is refused and the
 * preview falls back to the server's render.
 *
 * Declared sizes can lie, so this is a first line only; the worker running
 * the parse (terminated on a timeout) is the second.
 */

/** The most an archive may inflate to, in bytes. */
export const MAX_INFLATED_BYTES = 400 * 1024 * 1024;
/** The most entries an archive may hold (a workbook has tens, rarely hundreds). */
export const MAX_ZIP_ENTRIES = 5_000;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

/** Throws when the archive is unreadable or would inflate past the budget. */
export function assertZipWithinBudget(buffer: ArrayBuffer): void {
  const view = new DataView(buffer);
  const length = buffer.byteLength;
  // The end-of-central-directory record sits in the last 22 bytes + comment (≤ 64 KB).
  let eocd = -1;
  for (let i = length - 22; i >= Math.max(0, length - 22 - 65_535); i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a workbook archive.");

  const entries = view.getUint16(eocd + 10, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || dirOffset === 0xffffffff) throw new Error("ZIP64 archives are not previewed.");
  if (entries > MAX_ZIP_ENTRIES) throw new Error("The archive has too many parts.");

  let offset = dirOffset;
  let total = 0;
  for (let n = 0; n < entries; n += 1) {
    if (offset + 46 > length || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error("The archive's directory is damaged.");
    }
    const size = view.getUint32(offset + 24, true);
    if (size === 0xffffffff) throw new Error("ZIP64 archives are not previewed.");
    total += size;
    if (total > MAX_INFLATED_BYTES) throw new Error("The workbook is too large to preview.");
    offset +=
      46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
}
