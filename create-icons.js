// Run: node create-icons.js
// Generates icon PNG files using pure Node.js (no external deps)

const fs = require('fs');
const path = require('path');

function createPNG(size) {
  const width = size, height = size;

  // Build raw RGBA pixel data with filter bytes
  const scanlines = [];
  for (let y = 0; y < height; y++) {
    const row = [0]; // filter type = None
    for (let x = 0; x < width; x++) {
      const px = getPixel(x, y, width, height);
      row.push(px.r, px.g, px.b, px.a);
    }
    scanlines.push(Buffer.from(row));
  }
  const rawData = Buffer.concat(scanlines);
  const compressed = zlibStore(rawData);

  const chunks = [
    makeChunk('IHDR', buildIHDR(width, height)),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ];

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, ...chunks]);
}

function getPixel(x, y, w, h) {
  const cx = w / 2, cy = h * 0.40;
  const pinR = w * 0.22;
  const r = w * 0.18;

  // Rounded rect mask
  if (!inRoundedRect(x, y, w, h, r)) return { r: 0, g: 0, b: 0, a: 0 };

  // Gradient background (top-left blue to bottom-right dark blue)
  const t = (x + y) / (w + h);
  const gr = Math.round(0 + (0) * t);
  const gg = Math.round(180 - 103 * t);
  const gb = Math.round(216 - 98 * t);

  // Map pin shape
  const dx = x - cx, dy = y - cy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const inCircle = dist <= pinR;
  const inTeardrop = dy > 0 && dy < pinR * 2.2 && Math.abs(dx) < pinR * Math.max(0, 1 - dy / (pinR * 2.2));
  const inHole = dist <= pinR * 0.42 && dy <= 0;

  if ((inCircle || inTeardrop) && !inHole) {
    return { r: 255, g: 255, b: 255, a: 255 };
  }

  return { r: gr, g: gg, b: gb, a: 255 };
}

function inRoundedRect(x, y, w, h, r) {
  const px = Math.max(r - x, 0, x - (w - r));
  const py = Math.max(r - y, 0, y - (h - r));
  return px * px + py * py <= r * r;
}

function buildIHDR(w, h) {
  const buf = Buffer.alloc(13);
  buf.writeUInt32BE(w, 0);
  buf.writeUInt32BE(h, 4);
  buf[8] = 8; buf[9] = 6;
  return buf;
}

function makeChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcVal = crc32(crcInput);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crcVal >>> 0, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// Store-only zlib (no compression, valid zlib stream)
function zlibStore(data) {
  const BSIZE = 32768;
  const out = [Buffer.from([0x78, 0x01])]; // zlib header
  for (let i = 0; i < data.length; i += BSIZE) {
    const block = data.slice(i, i + BSIZE);
    const last = (i + BSIZE >= data.length) ? 1 : 0;
    const len = block.length;
    const nlen = (~len) & 0xffff;
    const hdr = Buffer.from([
      last,
      len & 0xff, (len >> 8) & 0xff,
      nlen & 0xff, (nlen >> 8) & 0xff
    ]);
    out.push(hdr, block);
  }
  const adler = adler32(data);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(adler >>> 0, 0);
  out.push(check);
  return Buffer.concat(out);
}

function adler32(data) {
  let s1 = 1 | 0, s2 = 0 | 0;
  for (let i = 0; i < data.length; i++) {
    s1 = (s1 + data[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function crc32(data) {
  const T = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    T[i] = c >>> 0;
  }
  let crc = 0xffffffff >>> 0;
  for (let i = 0; i < data.length; i++) {
    crc = (T[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const iconsDir = path.join(__dirname, 'icons');
if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir);

[16, 48, 128].forEach(size => {
  const png = createPNG(size);
  const out = path.join(iconsDir, `icon${size}.png`);
  fs.writeFileSync(out, png);
  console.log(`Created icons/icon${size}.png (${png.length} bytes)`);
});
console.log('\nDone!');
