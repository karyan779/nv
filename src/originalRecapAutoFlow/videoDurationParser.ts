/**
 * ORIGINAL RECAP AUTO FLOW — Pure Client-Side Video Container Duration Parser
 *
 * Strictly isolated helper that reads exact video duration directly from local
 * MP4/MOV (`moov` -> `mvhd`) and WebM/Matroska (EBML `Info` -> `TimestampScale` + `Duration`)
 * binary headers using tiny file slices (no upload required, works even when browser
 * `<video>` codecs or headless environments cannot decode the stream).
 */

const FOURCC_MOOV = 0x6d6f6f76; // 'moov'
const FOURCC_MVHD = 0x6d766864; // 'mvhd'

const MAX_REASONABLE_DURATION_SEC = 86400 * 7; // 7 days sanity ceiling

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    ((bytes[offset + 1] << 16) >>> 0) +
    ((bytes[offset + 2] << 8) >>> 0) +
    bytes[offset + 3]
  );
}

function readUint64BE(bytes: Uint8Array, offset: number): number {
  const high = readUint32BE(bytes, offset);
  const low = readUint32BE(bytes, offset + 4);
  return high * 4294967296 + low;
}

function parseMvhdBoxPayload(bytes: Uint8Array, payloadOffset: number, payloadLen: number): number | null {
  if (payloadLen < 20 || payloadOffset + 20 > bytes.length) return null;
  const version = bytes[payloadOffset];
  // flags are 3 bytes (payloadOffset + 1 .. payloadOffset + 3), normally 0
  if (version === 0) {
    if (payloadLen < 20 || payloadOffset + 20 > bytes.length) return null;
    const timescale = readUint32BE(bytes, payloadOffset + 12);
    const duration = readUint32BE(bytes, payloadOffset + 16);
    if (timescale <= 0 || duration <= 0 || duration === 0xffffffff) return null;
    const sec = duration / timescale;
    return Number.isFinite(sec) && sec > 0 && sec < MAX_REASONABLE_DURATION_SEC ? sec : null;
  }
  if (version === 1) {
    if (payloadLen < 32 || payloadOffset + 32 > bytes.length) return null;
    const timescale = readUint32BE(bytes, payloadOffset + 20);
    const duration = readUint64BE(bytes, payloadOffset + 24);
    if (timescale <= 0 || duration <= 0) return null;
    const sec = duration / timescale;
    return Number.isFinite(sec) && sec > 0 && sec < MAX_REASONABLE_DURATION_SEC ? sec : null;
  }
  return null;
}

/**
 * Extracts duration in seconds from an MP4/MOV/M4V byte buffer.
 * Works both for complete/head buffers (structured `moov` -> `mvhd` box walk)
 * and tail-slice buffers (validated `mvhd` box scan when `moov` sits at EOF).
 */
export function parseMp4DurationSecFromBuffer(bytes: Uint8Array): number | null {
  if (!bytes || bytes.length < 32) return null;

  // Pass 1: Structured ISO-BMFF top-level box walk
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const size32 = readUint32BE(bytes, offset);
    const type = readUint32BE(bytes, offset + 4);
    let headerSize = 8;
    let boxSize = size32;

    if (size32 === 1) {
      if (offset + 16 > bytes.length) break;
      boxSize = readUint64BE(bytes, offset + 8);
      headerSize = 16;
    } else if (size32 === 0) {
      boxSize = bytes.length - offset;
    }

    if (boxSize < headerSize || boxSize > 100 * 1024 * 1024 * 1024) {
      break;
    }

    if (type === FOURCC_MOOV) {
      const moovEnd = Math.min(bytes.length, offset + boxSize);
      let inner = offset + headerSize;
      while (inner + 8 <= moovEnd) {
        const innerSize32 = readUint32BE(bytes, inner);
        const innerType = readUint32BE(bytes, inner + 4);
        let innerHeader = 8;
        let innerSize = innerSize32;
        if (innerSize32 === 1) {
          if (inner + 16 > moovEnd) break;
          innerSize = readUint64BE(bytes, inner + 8);
          innerHeader = 16;
        } else if (innerSize32 === 0) {
          innerSize = moovEnd - inner;
        }
        if (innerSize < innerHeader) break;
        if (innerType === FOURCC_MVHD) {
          const parsed = parseMvhdBoxPayload(
            bytes,
            inner + innerHeader,
            Math.min(innerSize - innerHeader, moovEnd - (inner + innerHeader))
          );
          if (parsed !== null) return parsed;
        }
        inner += innerSize;
      }
    }

    if (offset + boxSize > bytes.length) break;
    offset += boxSize;
  }

  // Pass 2: Validated `mvhd` signature scan (handles tail slices starting mid-`mdat`)
  for (let i = 4; i + 36 <= bytes.length; i++) {
    if (
      bytes[i] === 0x6d && // 'm'
      bytes[i + 1] === 0x76 && // 'v'
      bytes[i + 2] === 0x68 && // 'h'
      bytes[i + 3] === 0x64 // 'd'
    ) {
      const boxSize = readUint32BE(bytes, i - 4);
      const version = bytes[i + 4];
      const flagsZero = bytes[i + 5] === 0 && bytes[i + 6] === 0 && bytes[i + 7] === 0;
      const expectedMinSize = version === 1 ? 112 : 100;
      if (flagsZero && (version === 0 || version === 1) && boxSize >= expectedMinSize && boxSize <= 256) {
        // Also validate playback rate field (fixed-point 16.16, normally 0x00010000) when available
        const rateOffset = version === 1 ? i + 4 + 32 : i + 4 + 20;
        const rateValid =
          rateOffset + 4 > bytes.length ||
          readUint32BE(bytes, rateOffset) === 0x00010000;
        if (rateValid) {
          const parsed = parseMvhdBoxPayload(bytes, i + 4, boxSize - 8);
          if (parsed !== null) return parsed;
        }
      }
    }
  }

  return null;
}

function readEbmlElementId(bytes: Uint8Array, offset: number): { id: number; length: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 4 || offset + length > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) {
    id = id * 256 + bytes[offset + i];
  }
  return { id, length };
}

function readEbmlVintSize(bytes: Uint8Array, offset: number): { value: number; length: number; unknown: boolean } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > bytes.length) return null;
  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = bytes[offset + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }
  return { value, length, unknown: allOnes };
}

function readBigEndianUint(bytes: Uint8Array, offset: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) {
    v = v * 256 + bytes[offset + i];
  }
  return v;
}

/**
 * Extracts duration in seconds from a WebM / Matroska (EBML) byte buffer.
 */
export function parseWebmDurationSecFromBuffer(bytes: Uint8Array): number | null {
  if (!bytes || bytes.length < 16) return null;
  // EBML magic header: 0x1A 0x45 0xDF 0xA3
  if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
    return null;
  }

  let offset = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Walk top-level EBML elements to locate Segment (0x18538067)
  let segmentStart = -1;
  let segmentEnd = bytes.length;
  while (offset < bytes.length) {
    const elemId = readEbmlElementId(bytes, offset);
    if (!elemId) break;
    offset += elemId.length;
    const elemSize = readEbmlVintSize(bytes, offset);
    if (!elemSize) break;
    offset += elemSize.length;

    if (elemId.id === 0x18538067) {
      segmentStart = offset;
      segmentEnd = elemSize.unknown ? bytes.length : Math.min(bytes.length, offset + elemSize.value);
      break;
    }
    if (elemSize.unknown) break;
    offset += elemSize.value;
  }

  if (segmentStart < 0) return null;

  // Walk Segment children to locate Info (0x1549A966)
  offset = segmentStart;
  while (offset < segmentEnd) {
    const elemId = readEbmlElementId(bytes, offset);
    if (!elemId) break;
    offset += elemId.length;
    const elemSize = readEbmlVintSize(bytes, offset);
    if (!elemSize) break;
    offset += elemSize.length;

    const childEnd = elemSize.unknown ? segmentEnd : Math.min(segmentEnd, offset + elemSize.value);

    if (elemId.id === 0x1549a966) {
      let timestampScale = 1_000_000; // Matroska default: 1ms in ns
      let rawDuration: number | null = null;
      let infoOffset = offset;
      while (infoOffset < childEnd) {
        const subId = readEbmlElementId(bytes, infoOffset);
        if (!subId) break;
        infoOffset += subId.length;
        const subSize = readEbmlVintSize(bytes, infoOffset);
        if (!subSize) break;
        infoOffset += subSize.length;
        if (subSize.unknown || infoOffset + subSize.value > childEnd) break;

        if (subId.id === 0x2ad7b1 && subSize.value >= 1 && subSize.value <= 8) {
          const ts = readBigEndianUint(bytes, infoOffset, subSize.value);
          if (ts > 0) timestampScale = ts;
        } else if (subId.id === 0x4489) {
          if (subSize.value === 4) {
            rawDuration = view.getFloat32(infoOffset, false);
          } else if (subSize.value === 8) {
            rawDuration = view.getFloat64(infoOffset, false);
          }
        }
        infoOffset += subSize.value;
      }

      if (rawDuration !== null && Number.isFinite(rawDuration) && rawDuration > 0) {
        const sec = (rawDuration * timestampScale) / 1e9;
        return Number.isFinite(sec) && sec > 0 && sec < MAX_REASONABLE_DURATION_SEC ? sec : null;
      }
      return null;
    }

    if (elemSize.unknown) break;
    offset = childEnd;
  }

  return null;
}

/**
 * Reads minimal head/tail byte slices from a browser `File` (MP4/MOV/WebM/MKV)
 * to extract video duration in milliseconds without uploading the file.
 */
export async function extractLocalVideoDurationSec(file: File): Promise<number | null> {
  try {
    const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB slice
    const headLen = Math.min(file.size, CHUNK_BYTES);
    if (headLen < 16) return null;

    const headBuf = new Uint8Array(await file.slice(0, headLen).arrayBuffer());

    // Try WebM/MKV first if EBML signature is present
    if (headBuf[0] === 0x1a && headBuf[1] === 0x45 && headBuf[2] === 0xdf && headBuf[3] === 0xa3) {
      const webmDur = parseWebmDurationSecFromBuffer(headBuf);
      if (webmDur !== null) return webmDur;
    }

    // Try MP4/MOV in head slice (faststart)
    const mp4HeadDur = parseMp4DurationSecFromBuffer(headBuf);
    if (mp4HeadDur !== null) return mp4HeadDur;

    // If `moov` sits at EOF (common for camera/FFmpeg recordings), inspect tail 2MB slice
    if (file.size > headLen) {
      const tailStart = Math.max(0, file.size - CHUNK_BYTES);
      const tailBuf = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
      const mp4TailDur = parseMp4DurationSecFromBuffer(tailBuf);
      if (mp4TailDur !== null) return mp4TailDur;
    }

    return null;
  } catch {
    return null;
  }
}
