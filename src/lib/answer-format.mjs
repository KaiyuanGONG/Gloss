// Answers in "reply" mode are notes in the user's language, a separator, then
// what to say in the meeting language. Older answers used ---EN---.
const SEPARATOR = /---(?:REPLY|EN)---/;
// A separator still arriving over the stream: hide it without delaying the notes.
const PARTIAL = /\n-+(?:R(?:E(?:P(?:L(?:Y)?)?)?)?|E(?:N)?)?-*$/;

/** @param {string} raw */
export function splitAnswer(raw) {
  const text = raw.trimStart();
  const replyFirst = "---REPLY---";
  if (replyFirst.startsWith(text) && text.startsWith("--"))
    return { chineseText: "", englishReply: "" };
  if (text.startsWith(replyFirst)) {
    const parts = text.slice(replyFirst.length).split("---NOTES---");
    const spoken = parts[0].replace(/\n-+(?:N(?:O(?:T(?:E(?:S)?)?)?)?)?-*$/, "");
    return { englishReply: spoken.trim(), chineseText: parts.slice(1).join("---NOTES---").trim() };
  }
  const match = raw.match(SEPARATOR);
  const marker = match?.index ?? -1;
  const notes = (
    marker < 0 ? raw.replace(PARTIAL, "") : raw.slice(0, marker)
  ).trim();
  return {
    // Preserve paragraphs and multiline formula environments for Markdown.
    chineseText: notes,
    englishReply:
      marker < 0 || !match ? "" : raw.slice(marker + match[0].length).trim(),
  };
}

/** Removes [n] citation markers, for answers that had no documents to cite. */
export function stripCitations(text) {
  return text.replace(/\s?\[\d+(?:\s?[,，、]\s?\d+)*\]/g, "");
}
