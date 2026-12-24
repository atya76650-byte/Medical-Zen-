const fs = require('fs');
const zlib = require('zlib');

function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) {
    crc = crc ^ buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const toCrc = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(toCrc), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createPng(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  
  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // 8-bit depth
  ihdr.writeUInt8(2, 9); // Color type 2 (RGB)
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);
  const ihdrChunk = makeChunk('IHDR', ihdr);

  // Raw image data with filter byte 0 at start of each scanline
  const raw = Buffer.alloc(height * (1 + width * 3));
  const tealR = 0x0f, tealG = 0x76, tealB = 0x6e;
  const whiteR = 0xff, whiteG = 0xff, whiteB = 0xff;

  let offset = 0;
  for (let y = 0; y < height; y++) {
    raw[offset++] = 0; // Filter byte: None
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      // Draw letter M on left (nx from 0.20 to 0.52, ny from 0.28 to 0.72)
      // and Z on right (nx from 0.58 to 0.82, ny from 0.28 to 0.72)
      let isWhite = false;
      if (ny >= 0.28 && ny <= 0.72) {
        // M: left stem, right stem, diagonals
        if (nx >= 0.20 && nx <= 0.26) isWhite = true;
        if (nx >= 0.46 && nx <= 0.52) isWhite = true;
        const diag1 = Math.abs((nx - 0.23) - (ny - 0.28) * 0.3) < 0.04;
        const diag2 = Math.abs((0.49 - nx) - (ny - 0.28) * 0.3) < 0.04;
        if (ny <= 0.56 && (diag1 || diag2)) isWhite = true;

        // Z: top bar, bottom bar, diagonal
        if (nx >= 0.58 && nx <= 0.82) {
          if (ny >= 0.28 && ny <= 0.36) isWhite = true;
          if (ny >= 0.64 && ny <= 0.72) isWhite = true;
          const diagZ = Math.abs((ny - 0.28) / (0.72 - 0.28) - (0.82 - nx) / (0.82 - 0.58)) < 0.12;
          if (diagZ) isWhite = true;
        }
      }

      if (isWhite) {
        raw[offset++] = whiteR;
        raw[offset++] = whiteG;
        raw[offset++] = whiteB;
      } else {
        raw[offset++] = tealR;
        raw[offset++] = tealG;
        raw[offset++] = tealB;
      }
    }
  }

  const compressed = zlib.deflateSync(raw);
  const idatChunk = makeChunk('IDAT', compressed);
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

fs.writeFileSync('public/icon-192.png', createPng(192, 192));
fs.writeFileSync('public/icon-512.png', createPng(512, 512));
fs.writeFileSync('public/icon-maskable-512.png', createPng(512, 512));
fs.writeFileSync('public/apple-touch-icon.png', createPng(180, 180));
console.log('Valid PNG icons written successfully!');
