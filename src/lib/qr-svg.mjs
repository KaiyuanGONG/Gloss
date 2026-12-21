// QR Model 2, version 5, level M, one UTF-8 byte segment. Even with a
// 256-bit base64url token, a full IPv4 pairing URL fits the 84-byte limit.
const SIZE = 37;
const BLOCK = 43;
const ECC = 24;

// Reed–Solomon arithmetic over GF(256), primitive polynomial x^8+x^4+x^3+x^2+1.
function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 0x80 ? 0x11d : 0);
    b >>= 1;
  }
  return result;
}

// Coefficients in descending order, roots 1, 2, ..., 2^23 in the field.
const generator = [1];
for (let i = 0, root = 1; i < ECC; i++, root = multiply(root, 2)) {
  generator.push(0);
  for (let j = i + 1; j > 0; j--) generator[j] ^= multiply(generator[j - 1], root);
}

function parity(data) {
  const remainder = new Uint8Array(ECC);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[ECC - 1] = 0;
    for (let j = 0; j < ECC; j++) remainder[j] ^= multiply(generator[j + 1], factor);
  }
  return remainder;
}

function codewords(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 84) throw new RangeError("QR v5-M byte limit exceeded");

  // 4-bit mode, 8-bit byte count, payload, 4-bit terminator, alternating pads.
  const data = new Uint8Array(2 * BLOCK);
  data[0] = 0x40 | (bytes.length >> 4);
  data[1] = bytes.length << 4;
  bytes.forEach((value, i) => {
    data[i + 1] |= value >> 4;
    data[i + 2] = value << 4;
  });
  for (let i = bytes.length + 2, pad = 0xec; i < data.length; i++, pad ^= 0xfd) data[i] = pad;

  const left = data.subarray(0, BLOCK), right = data.subarray(BLOCK);
  const a = parity(left), b = parity(right), result = [];
  for (let i = 0; i < BLOCK; i++) result.push(left[i], right[i]);
  for (let i = 0; i < ECC; i++) result.push(a[i], b[i]);
  return result;
}

const masks = [
  (x, y) => (x + y) % 2,
  (x, y) => y % 2,
  (x) => x % 3,
  (x, y) => (x + y) % 3,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2,
  (x, y) => (x * y) % 2 + (x * y) % 3,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2,
];

function symbol(words, mask) {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  for (let i = 8; i < SIZE - 8; i++) grid[i][6] = grid[6][i] = i % 2 === 0;
  for (const [cx, cy] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]]) {
    for (let y = Math.max(0, cy - 4); y <= Math.min(SIZE - 1, cy + 4); y++) {
      for (let x = Math.max(0, cx - 4); x <= Math.min(SIZE - 1, cx + 4); x++) {
        const radius = Math.max(Math.abs(x - cx), Math.abs(y - cy));
        grid[y][x] = radius !== 2 && radius !== 4;
      }
    }
  }
  // The only alignment pattern that does not overlap a finder.
  for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) grid[30 + y][30 + x] = Math.max(Math.abs(x), Math.abs(y)) !== 1;
  }

  // Level M is 00. Protect the format bits with BCH(15,5), then place both copies.
  let check = mask;
  for (let i = 0; i < 10; i++) check = (check << 1) ^ (check & 0x200 ? 0x537 : 0);
  const format = ((mask << 10) | check) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const dark = Boolean(format & (1 << i));
    if (i < 8) grid[i < 6 ? i : i + 1][8] = grid[8][SIZE - 1 - i] = dark;
    else grid[8][i === 8 ? 7 : 14 - i] = grid[SIZE - 15 + i][8] = dark;
  }
  grid[SIZE - 8][8] = true;

  let bit = 0, upward = true;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right--; // Skip the timing column.
    for (let row = 0; row < SIZE; row++) {
      const y = upward ? SIZE - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        if (grid[y][x] !== null) continue;
        const byte = words[bit >> 3] ?? 0; // seven zero remainder bits
        const dark = Boolean(byte & (0x80 >> (bit % 8)));
        grid[y][x] = dark !== (masks[mask](x, y) === 0);
        bit++;
      }
    }
    upward = !upward;
  }
  return grid;
}

// Score runs, finder-like patterns, monochrome squares and dark/light balance.
function linePenalty(line) {
  let score = 0, run = 0, pattern = 0;
  for (let i = 0; i < SIZE; i++) {
    run = line[i] === line[i - 1] ? run + 1 : 1;
    if (run >= 5) score += run === 5 ? 3 : 1;
    pattern = ((pattern << 1) | Number(line[i])) & 0x7ff;
    if (i >= 10 && (pattern === 0x05d || pattern === 0x5d0)) score += 40;
  }
  return score;
}

function penalty(grid) {
  let score = 0, dark = 0;
  for (let y = 0; y < SIZE; y++) {
    score += linePenalty(grid[y]) + linePenalty(grid.map(row => row[y]));
    for (let x = 0; x < SIZE; x++) {
      const cell = grid[y][x];
      if (cell) dark++;
      if (x && y && cell === grid[y][x - 1] && cell === grid[y - 1][x] && cell === grid[y - 1][x - 1]) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs(20 * dark / (SIZE * SIZE) - 10));
}

/** Dark modules in row order, excluding the quiet zone. */
export function qrMatrix(text) {
  const words = codewords(text);
  let best, lowest = Infinity;
  for (let mask = 0; mask < masks.length; mask++) {
    const grid = symbol(words, mask);
    const score = penalty(grid);
    if (score < lowest) {
      lowest = score;
      best = grid;
    }
  }
  return best;
}

/** Emit only module coordinates, never the text or URL. Keep four quiet modules on all sides. */
export function qrSvg(text) {
  let path = "";
  qrMatrix(text).forEach((row, y) => {
    for (let x = 0; x < SIZE;) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (row[x]) x++;
      path += `M${start + 4} ${y + 4}h${x - start}v1H${start + 4}z`;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="0 0 45 45" shape-rendering="crispEdges"><rect width="45" height="45" fill="white"/><path fill="black" d="${path}"/></svg>`;
}
