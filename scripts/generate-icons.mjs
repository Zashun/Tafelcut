import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const iconsDir = path.resolve('src-tauri/icons');
fs.mkdirSync(iconsDir, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createRgbaPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      // Rounded square badge in NLE dark + sky/red cut accent
      const dx = Math.max(0, Math.abs(x - cx + 0.5) - (size * 0.42 - radius));
      const dy = Math.max(0, Math.abs(y - cy + 0.5) - (size * 0.42 - radius));
      const dist = Math.hypot(dx, dy);

      if (dist > radius + 1) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Inner scissor / timeline cut bar motif
      const nx = x / size;
      const ny = y / size;
      let r = 20;
      let g = 26;
      let b = 38;

      if (ny > 0.34 && ny < 0.66 && nx > 0.18 && nx < 0.82) {
        if (nx > 0.44 && nx < 0.56) {
          // Red AI cut block
          r = 239;
          g = 68;
          b = 68;
        } else if (nx >= 0.56) {
          // Sky accent keep block
          r = 56;
          g = 189;
          b = 248;
        } else {
          // Slate keep block
          r = 51;
          g = 65;
          b = 85;
        }
      }

      // Playhead line
      if (Math.abs(nx - 0.5) < 0.025 && ny > 0.2 && ny < 0.8) {
        r = 248;
        g = 250;
        b = 252;
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createIcoFromPngs(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

const png32 = createRgbaPng(32);
const png128 = createRgbaPng(128);
const png256 = createRgbaPng(256);

fs.writeFileSync(path.join(iconsDir, '32x32.png'), png32);
fs.writeFileSync(path.join(iconsDir, '128x128.png'), png128);
fs.writeFileSync(path.join(iconsDir, 'icon.png'), png256);
fs.writeFileSync(
  path.join(iconsDir, 'icon.ico'),
  createIcoFromPngs([
    { size: 32, png: png32 },
    { size: 128, png: png128 },
    { size: 256, png: png256 },
  ])
);

console.log('Generated Tauri icons in src-tauri/icons/');
