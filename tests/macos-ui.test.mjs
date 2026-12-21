import assert from "node:assert/strict";
import test from "node:test";
import { globalKeys, macClicksHint, macHideHint, macKey, macShareHint } from "../src/lib/desktop-ui.ts";
import { alwaysLocal, describeRoute } from "../src/lib/data-routes.mjs";

const zh = (text) => text;
const en = (_, text) => text;

test("Mac help shows the native accelerators and preserves Windows shortcuts", () => {
  const mac = globalKeys("en", true, []);
  assert.deepEqual(mac.map(([key]) => key), ["⌘⌥⇧B", "⌘⌥⇧G", "⌘⌥⇧H", "⌘⌥⇧S", "⌘⌥⇧L", "⌘⌥⇧T"]);
  assert.match(macHideHint(zh, []), /⌘⌥⇧B/);
  assert.match(macClicksHint(en, []), /⌘⌥⇧T/);
  assert.deepEqual(globalKeys("zh", false, null).map(([key]) => key),
    ["G", "H", "S", "L", "T"].map(key => "Ctrl+Alt+Shift+" + key));
});

test("failed or unconfirmed Mac shortcut registration offers independent recovery paths", () => {
  for (const failed of [null, ["hide", "clickthrough"]]) {
    assert.equal(macKey("hide", failed), null);
    assert.match(macHideHint(zh, failed), /程序坞/);
    assert.match(macHideHint(en, failed), /Dock/);
    assert.match(macClicksHint(zh, failed), /菜单/);
    assert.match(macClicksHint(en, failed), /Restore floating window interaction/);
    assert.doesNotMatch(macHideHint(en, failed) + macClicksHint(zh, failed), /⌘/);
  }
  const shortcuts = new Map(globalKeys("en", true, ["hide"]));
  assert.match(shortcuts.get("⌘⌥⇧B"), /unavailable/);
  assert.doesNotMatch(shortcuts.get("⌘⌥⇧G"), /unavailable/);
});

test("Mac guidance discloses sharing risk and ephemeral level readings without changing Windows copy", () => {
  assert.match(macShareHint(zh), /可能看到.*悬浮窗/);
  assert.match(macShareHint(en), /may show both Gloss windows/);
  const details = alwaysLocal("en", { mac: true }).join(" ");
  assert.match(details, /PaddleOCR/);
  assert.match(details, /never saved or uploaded/);
  assert.doesNotMatch(alwaysLocal("en", { windows: true }).join(" "), /PaddleOCR|Level readings/);
  assert.match(describeRoute({ job: "screen", how: "ocrOnly" }, "zh", { mac: true }), /PaddleOCR/);
  assert.match(describeRoute({ job: "screen", how: "vision", place: "service", service: "Provider" }, "en", { mac: true }), /Provider/);
});
