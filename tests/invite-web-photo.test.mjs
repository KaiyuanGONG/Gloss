import assert from "node:assert/strict";
import test from "node:test";
import { readPhotoReply } from "../server/invite-web/photo.mjs";

test("A photo reading is split into its title, points and text", () => {
  assert.deepEqual(readPhotoReply("TITLE: Q3 预算\nPOINTS:\n- 工具投入 $15,000\n* 分三个季度摊销\nTEXT:\nQ3 Budget\nTooling $15,000"), {
    title: "Q3 预算", points: ["工具投入 $15,000", "分三个季度摊销"], text: "Q3 Budget\nTooling $15,000",
  });
  assert.deepEqual(readPhotoReply("TITLE：白板\nTEXT:\nline one\nline two"), { title: "白板", points: [], text: "line one\nline two" });
  assert.deepEqual(readPhotoReply("TITLE: Nothing readable\nPOINTS:\nTEXT:"), { title: "Nothing readable", points: [], text: "" });
});

test("Text read from a photo keeps lines that look like headings, and a reply without headings stays whole", () => {
  assert.deepEqual(readPhotoReply("TITLE: Agenda\nPOINTS:\n- one\nTEXT:\nTitle: Q3\nPoints: 3"), {
    title: "Agenda", points: ["one"], text: "Title: Q3\nPoints: 3",
  });
  assert.deepEqual(readPhotoReply("A slide about the budget."), { title: "", points: [], text: "A slide about the budget." });
  assert.equal(readPhotoReply("TITLE: Many\nPOINTS:\n- 1\n- 2\n- 3\n- 4\n- 5\n- 6\n- 7").points.length, 6);
});
