export const IMAGE_HEADER_BYTES = 128 * 1024;

type Dimensions = { width: number; height: number };

function jpegFrame(view: DataView): Dimensions | null {
  // Skip metadata by segment length. It can include an entire smaller JPEG.
  let pos = 2;
  while (pos < view.byteLength && view.getUint8(pos) === 255) {
    while (pos < view.byteLength && view.getUint8(pos) === 255) pos++;
    if (pos + 3 > view.byteLength) break;
    const tag = view.getUint8(pos++);
    if (tag === 0xda || tag === 0xd9) break;
    if (tag === 1 || (tag >= 0xd0 && tag <= 0xd7)) continue;
    const length = view.getUint16(pos);
    if (length < 2) break;
    if ((tag & 0xf0) === 0xc0 && ![0xc4, 0xc8, 0xcc].includes(tag)) {
      if (length < 7 || pos + 7 > view.byteLength) break;
      return { height: view.getUint16(pos + 3), width: view.getUint16(pos + 5) };
    }
    pos += length;
  }
  return null;
}

function dimensions(bytes: Uint8Array): Dimensions | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const matches = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) if (bytes[at + i] !== value.charCodeAt(i)) return false;
    return true;
  };
  if (matches(0, "\xff\xd8")) return jpegFrame(view);
  if (bytes.length >= 10 && (matches(0, "GIF87a") || matches(0, "GIF89a")))
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  const pair = (at: number) => ({ width: view.getUint32(at), height: view.getUint32(at + 4) });
  if (bytes.length >= 24 && matches(0, "\x89PNG\r\n\x1a\n") && matches(12, "IHDR")) return pair(16);
  if (matches(0, "RIFF") && matches(8, "WEBPVP8")) {
    if (bytes.length >= 25 && matches(15, "L") && bytes[20] === 47) {
      const packed = view.getUint32(21, true);
      return { width: (packed & 16383) + 1, height: ((packed >>> 14) & 16383) + 1 };
    }
    if (bytes.length < 30) return null;
    if (matches(15, " ") && matches(23, "\x9d\x01\x2a"))
      return { width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 };
    if (matches(15, "X")) {
      const pixels = (at: number) => 1 + view.getUint16(at, true) + bytes[at + 2] * 65536;
      return { width: pixels(24), height: pixels(27) };
    }
  }
  if (matches(4, "ftyp")) {
    let avif = false;
    for (let i = 8; i + 4 <= Math.min(view.getUint32(0), 64); i += 4) {
      if (matches(i, "avif") || matches(i, "avis")) avif = true;
    }
    if (!avif) return null;
    // An AVIF thumbnail has its own spatial extents box.
    let full: Dimensions | null = null;
    for (let i = 16; i + 16 <= bytes.length; i++) {
      if (!matches(i, "ispe")) continue;
      const found = pair(i + 8);
      if (!full || full.width * full.height < found.width * found.height) full = found;
    }
    return full;
  }
  return null;
}

export function imageSize(data: Uint8Array): Dimensions | null {
  const size = dimensions(data.subarray(0, IMAGE_HEADER_BYTES));
  return size?.width && size.height ? size : null;
}
