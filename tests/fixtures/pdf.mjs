// A tiny PDF writer for tests: text pages, empty pages and pages that are one
// image of blocky letters, so a "scan" has real letter shapes to read.

// 5×7 letters for the image pages, so a "scan" has real letter shapes.
const FONT = {
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};

/** Black letters on white, `cell` pixels per dot, as 8-bit gray. */
export function letterImage(text, cell = 10) {
  const margin = 4 * cell;
  const width = margin * 2 + text.length * 6 * cell;
  const height = margin * 2 + 7 * cell;
  const pixels = new Uint8Array(width * height).fill(255);
  [...text].forEach((ch, k) => {
    FONT[ch].forEach((row, y) =>
      [...row].forEach((dot, x) => {
        if (dot !== "#") return;
        for (let dy = 0; dy < cell; dy++)
          for (let dx = 0; dx < cell; dx++)
            pixels[(margin + y * cell + dy) * width + margin + (k * 6 + x) * cell + dx] = 0;
      }),
    );
  });
  return { width, height, hex: Buffer.from(pixels).toString("hex") };
}

/**
 * @param {({ text: string, size?: number } | { image: string } | null)[]} pages
 *   text drawn in Helvetica, a picture of letters, or nothing
 */
export function makePdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const catalog = add(null);
  const tree = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = pages.map((page) => {
    let resources = "<< >>";
    let ops = "";
    if (page && "text" in page) {
      const size = page.size ?? 14;
      resources = `<< /Font << /F1 ${font} 0 R >> >>`;
      ops = page.text
        .split("\n")
        .map((line, i) => `BT /F1 ${size} Tf 72 ${720 - i * size * 1.4} Td (${line}) Tj ET`)
        .join("\n");
    } else if (page && "image" in page) {
      const img = letterImage(page.image);
      const image = add(
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${img.hex.length + 1} >>\nstream\n${img.hex}>\nendstream`,
      );
      resources = `<< /XObject << /Im1 ${image} 0 R >> >>`;
      const w = 468;
      const h = Math.round((w * img.height) / img.width);
      ops = `q ${w} 0 0 ${h} 72 ${700 - h} cm /Im1 Do Q`;
    }
    const contents = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contents} 0 R >>`,
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
