// Generate crisp PNG previews of the Kingmaker app window for the welcome email.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'onboarding');

const FONT = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0e],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x01, 0x01, 0x01, 0x01, 0x11, 0x11, 0x0e],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0e, 0x11, 0x10, 0x0e, 0x01, 0x11, 0x0e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0a],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  0: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  1: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  2: [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  3: [0x0e, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0e],
  4: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  5: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  6: [0x0e, 0x10, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  7: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  8: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  9: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x01, 0x0e],
  '.': [0, 0, 0, 0, 0, 0x04, 0x04],
  ',': [0, 0, 0, 0, 0x04, 0x04, 0x08],
  ':': [0, 0x04, 0x04, 0, 0x04, 0x04, 0],
  '-': [0, 0, 0, 0x0e, 0, 0, 0],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '@': [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e],
};

function chunk(type, data) {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}

function canvas(width, height, fill = [8, 8, 10, 255]) {
  const px = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    px[i * 4] = fill[0]; px[i * 4 + 1] = fill[1]; px[i * 4 + 2] = fill[2]; px[i * 4 + 3] = fill[3];
  }
  const set = (x, y, c) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3] ?? 255;
  };
  const rect = (x0, y0, x1, y1, c) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y, c); };
  const round = (x0, y0, x1, y1, r, c) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const cx = x < x0 + r ? x0 + r : x >= x1 - r ? x1 - r - 1 : x;
      const cy = y < y0 + r ? y0 + r : y >= y1 - r ? y1 - r - 1 : y;
      const dx = x - cx, dy = y - cy;
      if (cx === x && cy === y || dx * dx + dy * dy <= r * r) set(x, y, c);
    }
  };
  const text = (str, x, y, c, scale = 2) => {
    let ox = x;
    for (const ch of String(str).toUpperCase()) {
      const g = FONT[ch] || FONT[' '];
      for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
        if (g[row] & (1 << (4 - col))) {
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) set(ox + col * scale + sx, y + row * scale + sy, c);
        }
      }
      ox += 6 * scale;
    }
  };
  const encode = () => {
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
      raw[y * (width * 4 + 1)] = 0;
      px.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  };
  return { rect, round, text, encode };
}

function windowPreview() {
  const c = canvas(960, 560);
  c.round(40, 36, 920, 524, 28, [16, 16, 20, 255]);
  c.rect(40, 36, 920, 92, [20, 20, 24, 255]);
  c.rect(40, 90, 920, 92, [42, 42, 48, 255]);
  c.round(60, 56, 76, 72, 8, [90, 90, 96, 255]);
  c.round(84, 56, 100, 72, 8, [90, 90, 96, 255]);
  c.round(108, 56, 124, 72, 8, [210, 210, 216, 255]);
  c.text('KINGMAKER', 400, 54, [232, 232, 236, 255], 2);
  c.rect(40, 92, 250, 524, [12, 12, 15, 255]);
  c.rect(249, 92, 250, 524, [42, 42, 48, 255]);
  c.round(60, 116, 230, 148, 8, [28, 28, 34, 255]);
  c.text('NEW CHAT', 74, 126, [220, 220, 226, 255], 2);
  c.round(60, 160, 230, 188, 8, [22, 22, 26, 255]);
  c.text('PROJECTS', 74, 170, [160, 160, 168, 255], 2);
  c.round(60, 200, 210, 224, 8, [22, 22, 26, 255]);
  c.text('RECENT', 74, 208, [160, 160, 168, 255], 2);
  c.round(278, 120, 700, 188, 12, [24, 24, 28, 255]);
  c.text('YOU', 294, 132, [180, 180, 188, 255], 2);
  c.text('WRITE A THANK-YOU NOTE', 294, 154, [220, 220, 226, 255], 2);
  c.round(278, 204, 860, 292, 12, [30, 30, 36, 255]);
  c.text('KINGMAKER', 294, 216, [180, 180, 188, 255], 2);
  c.text('HERE IS A DRAFT. NOTHING IS SENT', 294, 238, [230, 230, 234, 255], 2);
  c.text('UNTIL YOU APPROVE IT.', 294, 260, [160, 160, 168, 255], 2);
  c.round(278, 448, 890, 500, 16, [10, 10, 12, 255]);
  c.text('ASK KINGMAKER ANYTHING', 296, 466, [120, 120, 128, 255], 2);
  c.round(800, 456, 878, 492, 12, [232, 232, 236, 255]);
  c.text('GO', 822, 466, [20, 20, 24, 255], 2);
  return c.encode();
}

function formPreview() {
  const c = canvas(960, 560, [7, 7, 9, 255]);
  c.round(250, 48, 710, 512, 24, [16, 16, 20, 255]);
  c.text('KINGMAKER', 286, 80, [215, 215, 219, 255], 2);
  c.rect(286, 112, 374, 116, [215, 215, 219, 255]);
  c.rect(386, 112, 474, 116, [42, 42, 49, 255]);
  c.rect(486, 112, 574, 116, [42, 42, 49, 255]);
  c.rect(586, 112, 674, 116, [42, 42, 49, 255]);
  c.text('ENTER YOUR EMAIL', 286, 148, [242, 242, 244, 255], 2);
  c.text('WE WILL SEND A 6-DIGIT CODE', 286, 180, [154, 154, 163, 255], 2);
  c.round(286, 230, 674, 278, 12, [10, 10, 13, 255]);
  c.text('YOU@EXAMPLE.COM', 302, 246, [120, 120, 128, 255], 2);
  c.round(286, 400, 674, 448, 12, [236, 236, 240, 255]);
  c.text('SEND CODE', 400, 416, [20, 20, 24, 255], 2);
  return c.encode();
}

function gatesPreview() {
  const c = canvas(960, 560);
  c.round(80, 70, 880, 490, 24, [16, 16, 20, 255]);
  c.text('WAITING FOR YOUR WORD', 120, 110, [242, 242, 244, 255], 2);
  c.round(120, 160, 840, 250, 14, [24, 24, 28, 255]);
  c.text('SEND THE THANK-YOU NOTE', 144, 188, [210, 210, 216, 255], 2);
  c.round(120, 270, 840, 360, 14, [24, 24, 28, 255]);
  c.text('NOTHING LEAVES THIS MAC YET', 144, 298, [210, 210, 216, 255], 2);
  c.round(120, 390, 300, 438, 12, [236, 236, 240, 255]);
  c.text('APPROVE', 156, 406, [20, 20, 24, 255], 2);
  c.round(316, 390, 470, 438, 12, [40, 40, 46, 255]);
  c.text('CANCEL', 348, 406, [220, 220, 226, 255], 2);
  return c.encode();
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'app-window.png'), windowPreview());
writeFileSync(join(OUT, 'onboarding-email.png'), formPreview());
writeFileSync(join(OUT, 'approval-gates.png'), gatesPreview());
console.log('wrote app-window.png, onboarding-email.png, approval-gates.png');
