import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 30_000 };
test.after(cleanup);

async function openInvite(t, wakeLockMode) {
  const store = openInviteStore(":memory:");
  const app = createInviteGateway({
    store,
    upstreamKey: "local-fixture",
    upstreamFetch: async () => Response.json({ text: "Meeting line." }),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["microphone"] });
  t.after(async () => {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  // The headless browser cannot reliably simulate OS tab backgrounding or power locks.
  await page.addInitScript(mode => {
    let visibility = "visible";
    Object.defineProperty(document, "visibilityState", { get: () => visibility });
    const calls = [];
    window.wakeFixture = {
      calls,
      setVisibility(value) {
        visibility = value;
        document.dispatchEvent(new Event("visibilitychange"));
      },
    };
    const wakeLock = mode === "unsupported" ? undefined : {
      async request(type) {
        calls.push(type);
        if (mode === "rejected") throw new DOMException("Wake lock unavailable", "NotAllowedError");
        const sentinel = new EventTarget();
        sentinel.type = type;
        sentinel.released = false;
        sentinel.release = async () => {
          if (sentinel.released) return;
          sentinel.released = true;
          calls.push("release");
          sentinel.dispatchEvent(new Event("release"));
        };
        if (mode === "pending") {
          await new Promise(resolve => { window.wakeFixture.resolveRequest = resolve; });
        }
        return sentinel;
      },
    };
    Object.defineProperty(navigator, "wakeLock", { value: wakeLock });
  }, wakeLockMode);
  const url = "http://127.0.0.1:" + server.address().port + "/v1#invite=" + store.issue().code;
  await page.goto(url);
  await page.locator("#target").selectOption("off");
  return { page, pageErrors };
}

async function expectWakeCalls(page, expected) {
  await page.waitForFunction(events => window.wakeFixture.calls.length >= events.length, expected);
  assert.deepEqual(await page.evaluate(() => window.wakeFixture.calls), expected);
}

test("Screen wake lock follows listening, tab visibility and meeting controls", options, async t => {
  const { page } = await openInvite(t, "normal");
  const pause = page.locator("#pause-btn");
  assert.deepEqual(await page.evaluate(() => window.wakeFixture.calls), []);
  await page.locator("#start").click();
  await expectWakeCalls(page, ["screen"]);

  await page.evaluate(() => window.wakeFixture.setVisibility("hidden"));
  await expectWakeCalls(page, ["screen", "release"]);
  await page.evaluate(() => window.wakeFixture.setVisibility("visible"));
  await expectWakeCalls(page, ["screen", "release", "screen"]);

  await pause.click();
  const pausedCalls = ["screen", "release", "screen", "release"];
  await expectWakeCalls(page, pausedCalls);
  await page.evaluate(() => {
    window.wakeFixture.setVisibility("hidden");
    window.wakeFixture.setVisibility("visible");
  });
  assert.deepEqual(await page.evaluate(() => window.wakeFixture.calls), pausedCalls);

  await pause.click();
  await expectWakeCalls(page, [...pausedCalls, "screen"]);
  await page.locator("#stop").click();
  await expectWakeCalls(page, [...pausedCalls, "screen", "release"]);
});

test("Pausing releases a wake lock request that resolves late", options, async t => {
  const { page } = await openInvite(t, "pending");
  await page.locator("#start").click();
  await expectWakeCalls(page, ["screen"]);
  await page.locator("#pause-btn").click();
  await page.evaluate(() => window.wakeFixture.resolveRequest());
  await expectWakeCalls(page, ["screen", "release"]);
});

for (const mode of ["unsupported", "rejected"]) {
  test(`Meeting controls work when screen wake lock is ${mode}`, options, async t => {
    const { page, pageErrors } = await openInvite(t, mode);
    await page.locator("#start").click();
    await page.locator("#meeting").waitFor();
    if (mode === "rejected") await expectWakeCalls(page, ["screen"]);
    await page.locator("#stop").click();
    await page.locator("#again").waitFor();
    assert.deepEqual(pageErrors, []);
  });
}
