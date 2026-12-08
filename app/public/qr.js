// Small QR code generator for ticket links (byte mode, versions 1–5, one error-correction block).
// Follows the QR Code spec (ISO/IEC 18004), structured like Project Nayuki's reference implementation.
// No dependencies, so tickets work on mall Wi-Fi without internet.
const QR = (() => {
  // [version, error-correction level, data codewords, error-correction codewords]: all single-block
  const TABLE = [[1, "M", 16, 10], [2, "M", 28, 16], [3, "M", 44, 26], [4, "L", 80, 20], [5, "L", 108, 26]];
  const gmul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z & 0xff; };
  function rsDivisor(degree) {
    const r = new Array(degree).fill(0); r[degree - 1] = 1; let root = 1;
    for (let i = 0; i < degree; i++) { for (let j = 0; j < degree; j++) { r[j] = gmul(r[j], root); if (j + 1 < degree) r[j] ^= r[j + 1]; } root = gmul(root, 2); }
    return r;
  }
  function rsRemainder(data, div) {
    const r = new Array(div.length).fill(0);
    for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= gmul(c, f); }); }
    return r;
  }
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];

  function encode(text) {
    const bytes = [...new TextEncoder().encode(text)];
    const row = TABLE.find(([, , d]) => 12 + bytes.length * 8 <= d * 8);
    if (!row) throw new Error("Text too long for this QR generator");
    const [ver, ecl, dataCw, ecCw] = row, size = ver * 4 + 17;
    // data bits: byte mode (0100), 8-bit length, the bytes, terminator, then pad bytes
    const bits = [], put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
    put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, dataCw * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
    for (let p = 0xec; data.length < dataCw; p ^= 0xec ^ 0x11) data.push(p);
    const all = data.concat(rsRemainder(data, rsDivisor(ecCw)));

    const M = [...Array(size)].map(() => Array(size).fill(false)), F = [...Array(size)].map(() => Array(size).fill(false));
    const set = (x, y, dark) => { M[y][x] = dark; F[y][x] = true; };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }                       // timing patterns
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])                                              // finder patterns
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
      }
    if (ver > 1) { const a = size - 7; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(a + dx, a + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
    const format = mask => {
      const d = ((ecl === "L" ? 1 : 0) << 3) | mask; let r = d;
      for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      const b = ((d << 10) | r) ^ 0x5412, g = i => ((b >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) set(8, i, g(i));
      set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, g(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, g(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, g(i));
      set(8, size - 8, true);                                                                                  // dark module
    };
    format(0);                                                                                                 // reserve the format area
    let i = 0;                                                                                                 // zig-zag codeword placement
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
        const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - v : v;
        if (!F[y][x] && i < all.length * 8) { M[y][x] = ((all[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
      }
    }
    const apply = m => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!F[y][x] && MASKS[m](x, y)) M[y][x] = !M[y][x]; };
    const penalty = () => {
      let p = 0;
      for (let k = 0; k < 2; k++) for (let a = 0; a < size; a++) {                                             // long runs
        let run = 1;
        for (let b = 1; b <= size; b++) {
          const cur = b < size ? (k ? M[b][a] : M[a][b]) : null, prev = k ? M[b - 1][a] : M[a][b - 1];
          if (cur === prev) run++; else { if (run >= 5) p += run - 2; run = 1; }
        }
      }
      for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {                                  // 2×2 blocks
        const c = M[y][x]; if (c === M[y][x + 1] && c === M[y + 1][x] && c === M[y + 1][x + 1]) p += 3;
      }
      let dark = 0; M.forEach(r => r.forEach(c => { dark += c; }));                                            // balance
      return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    };
    let best = 0, bestP = Infinity;
    for (let m = 0; m < 8; m++) { apply(m); format(m); const sc = penalty(); if (sc < bestP) { bestP = sc; best = m; } apply(m); }
    apply(best); format(best);
    return M;
  }

  // SVG markup with a 4-module quiet zone
  function svg(text, { px = 200, dark = "#000", light = "#fff" } = {}) {
    const M = encode(text), q = 4, n = M.length + q * 2;
    let d = ""; M.forEach((r, y) => r.forEach((c, x) => { if (c) d += `M${x + q},${y + q}h1v1h-1z`; }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
  }
  return { encode, svg };
})();
if (typeof module !== "undefined") module.exports = QR;
