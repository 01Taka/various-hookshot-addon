// 小さな PNG の読み書き（依存なし）。ドット絵の変換とテストで使う。
// 書き出しは常に 8bit RGBA。読み込みは非インターレースの 8/16bit・パレット・グレースケールに対応する。
import fs from "node:fs";
import zlib from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let r = 0xffffffff;
  for (const x of buf) r = CRC_TABLE[(r ^ x) & 255] ^ (r >>> 8);
  return (r ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** @param {{w:number,h:number,px:Uint8Array}} image */
export function encodePng(image) {
  const { w, h, px } = image;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function writePng(file, image) {
  fs.writeFileSync(file, encodePng(image));
}

/** @param {Uint8Array} input */
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let p = 8;
  let ihdr, plte, trns;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString("ascii", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") ihdr = data;
    else if (type === "PLTE") plte = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    p += 12 + len;
  }
  if (!ihdr) throw new Error("PNG に IHDR がない");
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), bd = ihdr[8], ct = ihdr[9];
  if (ihdr[12]) throw new Error("インターレースの PNG は読めない");
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  const bpp = Math.max(1, (ch * bd) / 8);
  const stride = Math.ceil((w * ch * bd) / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  const sample = (y, i) => {
    if (bd === 8) return out[y * stride + i];
    if (bd === 16) return out[y * stride + i * 2];
    const per = 8 / bd, byte = out[y * stride + Math.floor(i / per)], sh = 8 - bd * ((i % per) + 1);
    return (byte >> sh) & ((1 << bd) - 1);
  };
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ct === 3) {
        const i = sample(y, x);
        px[o] = plte[i * 3]; px[o + 1] = plte[i * 3 + 1]; px[o + 2] = plte[i * 3 + 2];
        px[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (ct === 6) {
        for (let k = 0; k < 4; k++) px[o + k] = sample(y, x * 4 + k);
      } else if (ct === 2) {
        for (let k = 0; k < 3; k++) px[o + k] = sample(y, x * 3 + k);
        px[o + 3] = 255;
      } else if (ct === 4) {
        px[o] = px[o + 1] = px[o + 2] = sample(y, x * 2);
        px[o + 3] = sample(y, x * 2 + 1);
      } else {
        px[o] = px[o + 1] = px[o + 2] = Math.round(sample(y, x) * (255 / ((1 << bd) - 1)));
        px[o + 3] = 255;
      }
    }
  }
  return { w, h, px };
}

export function readPng(file) {
  return decodePng(fs.readFileSync(file));
}
