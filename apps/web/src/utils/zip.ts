/**
 * Minimal zero-dependency ZIP reader for browser-side exports (Instagram, TikTok, YouTube Takeout).
 * Reads only text-based data files (.json, .csv, .html, .htm, .txt) using the browser's native
 * DecompressionStream('deflate-raw') so exports never leave the user's device before parsing.
 */

const TEXT_EXTENSIONS = /\.(json|csv|html?|txt)$/i;

export interface ZipTextEntry {
  name: string;
  text: string;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot unzip files directly. Extract the ZIP first and select the JSON/CSV/HTML file.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  // Copy into a fresh ArrayBuffer-backed Uint8Array for strict Blob/BufferSource compatibility
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close());
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/** Finds the End of Central Directory record (signature 0x06054b50) scanning backwards. */
function findEocd(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 65_557);
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

/** Phones can't hold multi-GB exports in memory; ask for the inner files instead. */
const MAX_ZIP_BYTES = 1024 * 1024 * 1024;
const TOO_BIG_MESSAGE =
  'This ZIP is too large to open here. Unzip it and upload just the files with your saves (.json, .html or .csv).';

export async function readZipTextFiles(file: File): Promise<ZipTextEntry[]> {
  if (file.size > MAX_ZIP_BYTES) throw new Error(TOO_BIG_MESSAGE);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const eocdOffset = findEocd(view);
  if (eocdOffset < 0) throw new Error('Invalid or corrupted ZIP file');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  // ZIP64 archives (over 4GB or 65,535 entries) mark these fields as 0xFFFF…
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) throw new Error(TOO_BIG_MESSAGE);

  const decoder = new TextDecoder('utf-8');
  const results: ZipTextEntry[] = [];
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= view.byteLength; idx++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;

    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name.startsWith('__MACOSX/') || !TEXT_EXTENSIONS.test(name)) continue;
    if (localHeaderOffset + 30 > view.byteLength) continue;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > view.byteLength) continue;

    const slice = bytes.subarray(dataStart, dataEnd);
    let plain: Uint8Array;
    if (method === 0) {
      plain = slice;
    } else if (method === 8) {
      try {
        plain = await inflateRaw(slice);
      } catch {
        continue; // one corrupt entry shouldn't sink the whole import
      }
    } else {
      continue;
    }

    results.push({ name, text: decoder.decode(plain) });
  }

  return results;
}
