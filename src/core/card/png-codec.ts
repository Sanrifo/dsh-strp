// Pure-TypeScript PNG tEXt chunk reader/writer for SillyTavern chara / ccv3 cards.

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

export function isPngBuffer(buf: Uint8Array): boolean {
  if (buf.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export function extractPngChunks(buf: Uint8Array): PngChunk[] {
  if (!isPngBuffer(buf)) {
    throw new Error('Invalid PNG signature');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const chunks: PngChunk[] = [];
  let offset = 8;

  while (offset + 12 <= buf.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      buf[offset + 4],
      buf[offset + 5],
      buf[offset + 6],
      buf[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    chunks.push({
      type,
      data: buf.subarray(dataStart, dataEnd),
    });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }

  return chunks;
}

export function encodePngChunks(chunks: PngChunk[]): Buffer {
  let total = 8;
  for (const ch of chunks) {
    total += 12 + ch.data.length;
  }
  const out = Buffer.allocUnsafe(total);
  out.set(PNG_SIGNATURE, 0);
  let offset = 8;

  for (const ch of chunks) {
    out.writeUInt32BE(ch.data.length, offset);
    out.write(ch.type, offset + 4, 4, 'ascii');
    out.set(ch.data, offset + 8);
    const crc = crc32(out.subarray(offset + 4, offset + 8 + ch.data.length));
    out.writeUInt32BE(crc, offset + 8 + ch.data.length);
    offset += 12 + ch.data.length;
  }
  return out;
}

function decodeTextChunk(data: Uint8Array): { keyword: string; text: string } | null {
  const nul = data.indexOf(0);
  if (nul === -1) return null;
  const keyword = Buffer.from(data.subarray(0, nul)).toString('latin1');
  const text = Buffer.from(data.subarray(nul + 1)).toString('latin1');
  return { keyword, text };
}

function encodeTextChunk(keyword: string, text: string): PngChunk {
  const keyBuf = Buffer.from(keyword, 'latin1');
  const textBuf = Buffer.from(text, 'latin1');
  const data = Buffer.allocUnsafe(keyBuf.length + 1 + textBuf.length);
  keyBuf.copy(data, 0);
  data[keyBuf.length] = 0;
  textBuf.copy(data, keyBuf.length + 1);
  return { type: 'tEXt', data };
}

/**
 * Read SillyTavern character JSON from PNG buffer.
 * Matches `SillyTavern/src/character-card-parser.js`: `ccv3` takes precedence over `chara`.
 */
export function readCardJsonFromPng(buf: Uint8Array): { json: string; sourceChunk: 'ccv3' | 'chara' } {
  const chunks = extractPngChunks(buf);
  let ccv3Text: string | undefined;
  let charaText: string | undefined;

  for (const ch of chunks) {
    if (ch.type !== 'tEXt') continue;
    const decoded = decodeTextChunk(ch.data);
    if (!decoded) continue;
    const keyLower = decoded.keyword.toLowerCase();
    if (keyLower === 'ccv3') ccv3Text = decoded.text;
    else if (keyLower === 'chara') charaText = decoded.text;
  }

  if (ccv3Text !== undefined) {
    return {
      json: Buffer.from(ccv3Text, 'base64').toString('utf8'),
      sourceChunk: 'ccv3',
    };
  }
  if (charaText !== undefined) {
    return {
      json: Buffer.from(charaText, 'base64').toString('utf8'),
      sourceChunk: 'chara',
    };
  }
  throw new Error('No chara or ccv3 PNG metadata chunk found');
}

/**
 * Write SillyTavern character JSON into PNG buffer (writes both `chara` and `ccv3` before IEND).
 */
export function writeCardJsonToPng(pngBuf: Uint8Array, cardObj: Record<string, unknown>): Buffer {
  const chunks = extractPngChunks(pngBuf).filter((ch) => {
    if (ch.type !== 'tEXt') return true;
    const decoded = decodeTextChunk(ch.data);
    if (!decoded) return true;
    const keyLower = decoded.keyword.toLowerCase();
    return keyLower !== 'chara' && keyLower !== 'ccv3';
  });

  const charaJson = JSON.stringify(cardObj);
  const v3Obj = {
    ...cardObj,
    spec: 'chara_card_v3',
    spec_version: '3.0',
  };
  const v3Json = JSON.stringify(v3Obj);

  const charaChunk = encodeTextChunk('chara', Buffer.from(charaJson, 'utf8').toString('base64'));
  const v3Chunk = encodeTextChunk('ccv3', Buffer.from(v3Json, 'utf8').toString('base64'));

  const iendIdx = chunks.findIndex((c) => c.type === 'IEND');
  if (iendIdx === -1) {
    chunks.push(charaChunk, v3Chunk);
  } else {
    chunks.splice(iendIdx, 0, charaChunk, v3Chunk);
  }
  return encodePngChunks(chunks);
}
