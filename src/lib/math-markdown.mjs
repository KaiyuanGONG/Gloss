/** Normalize model math delimiters without changing examples in code spans/fences. */
export function normalizeMathMarkdown(text, pending = false) {
  const code = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;
  return text
    .split(code)
    .map((part, i) => (i % 2 ? part : normalize(part, pending)))
    .join("");
}

function normalize(text, pending) {
  let out = "";
  for (let i = 0; i < text.length;) {
    if (text.startsWith("\\$", i)) {
      out += "\\$";
      i += 2;
      continue;
    }
    const open = ["\\[", "\\(", "$$", "$"].find((s) => text.startsWith(s, i));
    if (!open) {
      out += text[i++];
      continue;
    }
    const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" : open;
    let end = text.indexOf(close, i + open.length);
    while (end > 0 && text[end - 1] === "\\")
      end = text.indexOf(close, end + close.length);
    // A price such as "$79 per seat and $200 setup" or "$189,600/年（$15,800/月）"
    // isn't a math pair: a formula starting with a digit has math syntax.
    if (open === "$" && /^\d/.test(text[i + 1] || "")) {
      const candidate = end < 0 ? "" : text.slice(i + 1, end);
      if (!candidate || !/[\\^_={}]/.test(candidate)) {
        out += "\\$";
        i++;
        continue;
      }
    }
    if (end < 0) {
      // Don't flash raw TeX while a formula is still arriving over SSE.
      out += pending ? "〔公式生成中…〕" : text.slice(i);
      break;
    }
    const formula = text.slice(i + open.length, end).trim();
    // "$\$189,600$": a price the model wrapped as math stays plain text.
    if (/^\\\$\s?[\d.,]+\s?(?:[kKmMbB]|million|billion)?$/.test(formula)) {
      out += `\\$${formula.slice(2)}`;
      i = end + close.length;
      continue;
    }
    const display = open === "\\[" || open === "$$";
    out += display ? `\n\n$$\n${formula}\n$$\n\n` : `$${formula}$`;
    i = end + close.length;
  }
  return out;
}
