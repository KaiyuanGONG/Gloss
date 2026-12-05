// Light effects under the site's Content-Security-Policy (style-src 'self').
//
// Nothing in this file sets a style attribute or an element's inline style:
//   - the ambient aura is painted on the <canvas data-aura>;
//   - the card spotlights, the stage tilt and the sliding tab pills are driven
//     by rewriting custom properties on the rules of /fx.css through the CSSOM.
//
// Pointer-driven effects run only with a fine pointer and without a
// reduced-motion preference. Otherwise the aura is painted once, as a still
// glow, and no frame loop runs.

const SHEET_PATH = "/fx.css";
const REACH = 240; // px around a card within which its edge starts to light up

const root = document.documentElement;
const fine = matchMedia("(hover: hover) and (pointer: fine)");
const still = matchMedia("(prefers-reduced-motion: reduce)");
const darkScheme = matchMedia("(prefers-color-scheme: dark)");
const sideBySide = matchMedia("(min-width: 64rem)");

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const approach = (dt, rate) => 1 - Math.exp(-dt * rate);
const isLive = () => fine.matches && !still.matches;
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : darkScheme.matches);

// ---------------------------------------------------------------- CSSOM slots

function findSheet() {
  for (const sheet of document.styleSheets) {
    try {
      if (sheet.href && new URL(sheet.href).pathname === SHEET_PATH) return sheet;
    } catch { /* Not a URL we can read; not ours. */ }
  }
  return null;
}

// One writer per rule of /fx.css. `rule` is a CSSStyleRule, so `declarations`
// is the declaration block of a stylesheet rule, never an element's own style.
function writerFor(rule) {
  const declarations = rule.style;
  const last = new Map();
  return (name, value) => {
    if (last.get(name) === value) return;
    last.set(name, value);
    declarations.setProperty(name, value);
  };
}

async function loadSlots() {
  let sheet = findSheet();
  if (!sheet) {
    const link = document.querySelector(`link[rel="stylesheet"][href^="${SHEET_PATH}"]`);
    if (!link) return new Map();
    await new Promise((resolve) => {
      link.addEventListener("load", resolve, { once: true });
      link.addEventListener("error", resolve, { once: true });
    });
    sheet = findSheet();
  }
  const slots = new Map();
  try {
    for (const rule of sheet?.cssRules ?? []) {
      if (rule.selectorText) slots.set(rule.selectorText, writerFor(rule));
    }
  } catch { /* The sheet did not load; the page works without these effects. */ }
  return slots;
}

// ----------------------------------------------------------------------- aura

const PALETTE = {
  light: {
    blend: "source-over",
    blue: [0, 113, 227],
    amber: [255, 149, 0],
    spark: [70, 160, 255],
    halo: 0.2, core: 0.25, companion: 0.46, sparkAlpha: 0.07, grain: 0.035,
  },
  dark: {
    blend: "lighter",
    blue: [10, 132, 255],
    amber: [255, 159, 10],
    spark: [150, 206, 255],
    halo: 0.15, core: 0.27, companion: 0.3, sparkAlpha: 0.1, grain: 0.05,
  },
};

function makeGrain() {
  const size = 96;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext("2d");
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = Math.random() < 0.5 ? 0 : 255;
    image.data[i] = v;
    image.data[i + 1] = v;
    image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return tile;
}

function createAura(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  // Glows carry no detail: half resolution is plenty and keeps each frame cheap.
  const SCALE = 0.5;
  const grain = ctx.createPattern(makeGrain(), "repeat");
  let width = 0;
  let height = 0;

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const w = Math.max(1, Math.floor(width * SCALE));
    const h = Math.max(1, Math.floor(height * SCALE));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  function glow(x, y, radius, [r, g, b], alpha, stretch = 0, angle = 0) {
    const colour = (a) => `rgba(${r},${g},${b},${a.toFixed(4)})`;
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, colour(alpha));
    gradient.addColorStop(0.22, colour(alpha * 0.8));
    gradient.addColorStop(0.48, colour(alpha * 0.38));
    gradient.addColorStop(0.74, colour(alpha * 0.1));
    gradient.addColorStop(1, colour(0));
    ctx.save();
    ctx.translate(x, y);
    if (stretch > 0.001) {
      ctx.rotate(angle);
      ctx.scale(1 + stretch, 1 - stretch * 0.32);
    }
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Each blob: { x, y, radius, colour key, alpha, stretch?, angle? } in CSS pixels.
  // A frame identical to the one already on the canvas is skipped (scrolling
  // with the pointer at rest asks for many of those).
  let painted = "";
  function paint(blobs) {
    const dark = isDark();
    const palette = dark ? PALETTE.dark : PALETTE.light;
    const signature = `${dark}|${canvas.width}x${canvas.height}|` +
      blobs.map((b) => `${b.x.toFixed(1)},${b.y.toFixed(1)},${b.radius.toFixed(1)},${(b.stretch ?? 0).toFixed(2)}`).join(";");
    if (signature === painted) return;
    painted = signature;
    // Clear the entire backing store before drawing in CSS pixels.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.globalCompositeOperation = palette.blend;
    for (const blob of blobs) {
      glow(blob.x, blob.y, blob.radius, palette[blob.colour], palette[blob.alpha] * (blob.gain ?? 1), blob.stretch, blob.angle);
    }
    // Film grain, only where there is light: hides gradient banding.
    if (grain) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-atop";
      ctx.globalAlpha = palette.grain;
      ctx.fillStyle = grain;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
    }
  }

  const base = () => clamp(Math.max(width, height) * 0.24, 250, 470);

  return {
    resize,
    base,
    size: () => ({ width, height }),
    paint,
    // No pointer to follow: a soft still glow, blue up right and amber down left.
    paintStill() {
      resize();
      const r = base();
      paint([
        { x: width * 0.84, y: height * 0.16, radius: r * 2.1, colour: "blue", alpha: "halo" },
        { x: width * 0.08, y: height * 0.8, radius: r * 1.5, colour: "amber", alpha: "companion", gain: 0.85 },
        { x: width * 0.8, y: height * 0.2, radius: r * 1.05, colour: "blue", alpha: "core", gain: 0.8 },
      ]);
    },
  };
}

// ----------------------------------------------------------------- spotlights

function createSpots(slots) {
  const cards = [];
  const byNode = new Map();
  for (const node of document.querySelectorAll("[data-spot]")) {
    const index = cards.length;
    const write = slots.get(`[data-glow="${index}"]`);
    if (!write) break; // Out of slots: add more rules to /fx.css.
    const glow = document.createElement("span");
    glow.className = "spot-glow";
    glow.dataset.glow = String(index);
    glow.setAttribute("aria-hidden", "true");
    node.append(glow);
    const card = { node, write, near: false, lit: false };
    cards.push(card);
    byNode.set(node, card);
  }
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) byNode.get(entry.target).near = entry.isIntersecting;
      },
      { rootMargin: `${REACH}px` },
    );
    for (const card of cards) observer.observe(card.node);
  } else {
    for (const card of cards) card.near = true;
  }

  function dim(card) {
    if (!card.lit) return;
    card.lit = false;
    card.write("--lit", "0");
  }

  return {
    update(pointer) {
      for (const card of cards) {
        if (!card.near || !pointer.inside) {
          dim(card);
          continue;
        }
        const rect = card.node.getBoundingClientRect();
        const dx = Math.max(rect.left - pointer.x, 0, pointer.x - rect.right);
        const dy = Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom);
        const distance = Math.hypot(dx, dy);
        if (distance >= REACH) {
          dim(card);
          continue;
        }
        const lit = 1 - distance / REACH;
        card.lit = true;
        card.write("--mx", `${Math.round(pointer.x - rect.left)}px`);
        card.write("--my", `${Math.round(pointer.y - rect.top)}px`);
        card.write("--lit", (lit * lit * (3 - 2 * lit)).toFixed(2));
      }
    },
    clear() {
      for (const card of cards) dim(card);
    },
  };
}

// ----------------------------------------------------------------- stage tilt

function createTilt(slots) {
  const stage = document.querySelector("[data-fx-tilt]");
  const write = slots.get("[data-fx-tilt]");
  if (!stage || !write) return null;
  const frame = stage.parentElement; // The untransformed box around the stage.
  let inView = true;
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; }).observe(frame);
  }
  const now = { rx: 0, ry: 0, sx: -12, sheen: 0 };
  const goal = { rx: 0, ry: 0, sx: 62, sheen: 0 };

  function commit() {
    write("--rx", `${now.rx.toFixed(2)}deg`);
    write("--ry", `${now.ry.toFixed(2)}deg`);
    write("--sx", `${now.sx.toFixed(1)}%`);
    write("--sheen", now.sheen.toFixed(2));
  }

  return {
    aim(pointer) {
      // At rest the stage leans a little toward the copy beside it.
      const restX = sideBySide.matches ? 1.1 : 0;
      const restY = sideBySide.matches ? -2.4 : 0;
      if (!pointer.seen || !pointer.inside || !inView) {
        Object.assign(goal, { rx: restX, ry: restY, sx: 62, sheen: 0.55 });
        return;
      }
      const rect = frame.getBoundingClientRect();
      const nx = clamp((pointer.x - (rect.left + rect.width / 2)) / (window.innerWidth / 2), -1, 1);
      const ny = clamp((pointer.y - (rect.top + rect.height / 2)) / (window.innerHeight / 2), -1, 1);
      const over = pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;
      // Over the stage itself it flattens, so its text stays crisp to read and click.
      const amount = over ? 0.3 : 1;
      goal.ry = (restY + nx * 2.6) * amount;
      goal.rx = (restX - ny * 2) * amount;
      goal.sx = clamp(((pointer.x - rect.left) / rect.width) * 100, -8, 108);
      goal.sheen = 0.45 + 0.55 * (1 - clamp(Math.abs(pointer.y - rect.top) / 360, 0, 1));
    },
    step(dt) {
      const k = approach(dt, 5.5);
      let moving = false;
      for (const key of ["rx", "ry", "sx", "sheen"]) {
        const delta = goal[key] - now[key];
        now[key] += delta * k;
        if (Math.abs(delta) > (key === "sx" ? 0.08 : 0.004)) moving = true;
        else now[key] = goal[key];
      }
      commit();
      return moving;
    },
    flatten() {
      Object.assign(now, { rx: 0, ry: 0, sx: 50, sheen: 0 });
      Object.assign(goal, now);
      commit();
    },
  };
}

// --------------------------------------------------------------- sliding pills

function createPills(slots) {
  for (const list of document.querySelectorAll("[data-pill]")) {
    const write = slots.get(`[data-pill="${list.dataset.pill}"]`);
    if (!write) continue;
    const sync = () => {
      const tab = list.querySelector('[aria-selected="true"]');
      if (!tab || !tab.offsetWidth) return;
      write("--pill-x", `${tab.offsetLeft}px`);
      write("--pill-y", `${tab.offsetTop}px`);
      write("--pill-w", `${tab.offsetWidth}px`);
      write("--pill-h", `${tab.offsetHeight}px`);
      list.classList.add("has-pill");
    };
    sync();
    // The pill starts in place; it only glides once it has somewhere to come from.
    requestAnimationFrame(() => requestAnimationFrame(() => list.classList.add("pill-live")));
    if ("ResizeObserver" in window) {
      const observer = new ResizeObserver(sync);
      observer.observe(list);
      for (const tab of list.querySelectorAll('[role="tab"]')) observer.observe(tab);
    }
    new MutationObserver(sync).observe(list, { attributes: true, subtree: true, attributeFilter: ["aria-selected"] });
  }
}

// ----------------------------------------------------------------------- boot

export async function initFx() {
  const slots = await loadSlots();
  createPills(slots);

  const canvas = document.querySelector("[data-aura]");
  const aura = canvas ? createAura(canvas) : null;
  const spots = createSpots(slots);
  const tilt = createTilt(slots);

  const pointer = { x: 0, y: 0, seen: false, inside: false, movedAt: -1e9 };
  // Springs, in CSS pixels. The companion trails the pointer and circles it.
  const core = { x: 0, y: 0 };
  const halo = { x: 0, y: 0 };
  const spark = { x: 0, y: 0 };
  const companion = { x: 0, y: 0 };
  let placed = false;
  let energy = 0;
  let orbit = -0.9;
  let frame = 0;
  let lastTime = 0;

  function target() {
    const { width, height } = aura ? aura.size() : { width: window.innerWidth, height: window.innerHeight };
    return pointer.seen ? { x: pointer.x, y: pointer.y } : { x: width * 0.7, y: height * 0.3 };
  }

  function tick(time) {
    frame = 0;
    const dt = clamp((time - lastTime) / 1000, 0.001, 0.05);
    lastTime = time;
    let moving = false;

    if (aura) {
      const goal = target();
      const r = aura.base();
      if (!placed) {
        placed = true;
        for (const blob of [core, halo, spark]) Object.assign(blob, goal);
        Object.assign(companion, { x: goal.x - r * 0.9, y: goal.y + r * 0.5 });
        energy = 1; // The first frames drift into place: a short settling moment.
        pointer.movedAt = time;
      }
      const recent = time - pointer.movedAt < 1500;
      energy += ((recent ? 1 : 0) - energy) * approach(dt, recent ? 5 : 0.9);
      orbit += dt * 0.85 * energy;

      const before = { x: core.x, y: core.y };
      const follow = (blob, to, rate) => {
        const k = approach(dt, rate);
        blob.x += (to.x - blob.x) * k;
        blob.y += (to.y - blob.y) * k;
        return Math.hypot(to.x - blob.x, to.y - blob.y);
      };
      const lag = follow(core, goal, 8.5);
      follow(spark, goal, 17);
      const haloLag = follow(halo, goal, 3.6);
      const vx = (core.x - before.x) / dt;
      const vy = (core.y - before.y) / dt;
      const speed = Math.hypot(vx, vy);
      const reach = r * (0.74 + 0.1 * Math.sin(orbit * 0.7));
      const around = {
        x: goal.x + Math.cos(orbit) * reach - clamp(vx * 0.07, -r * 0.5, r * 0.5),
        y: goal.y + Math.sin(orbit) * reach * 0.72 - clamp(vy * 0.07, -r * 0.5, r * 0.5),
      };
      const companionLag = follow(companion, around, 2.4);
      const breathe = 1 + 0.05 * Math.sin(orbit * 1.6);

      aura.paint([
        { x: halo.x, y: halo.y, radius: r * 2.05, colour: "blue", alpha: "halo" },
        { x: companion.x, y: companion.y, radius: r * 1.28 * breathe, colour: "amber", alpha: "companion" },
        { x: core.x, y: core.y, radius: r, colour: "blue", alpha: "core", stretch: clamp(speed / 2600, 0, 0.3), angle: Math.atan2(vy, vx) },
        { x: spark.x, y: spark.y, radius: r * 0.36, colour: "spark", alpha: "sparkAlpha" },
      ]);
      moving = lag > 0.4 || haloLag > 0.4 || companionLag > 0.6 || energy > 0.015;
    }

    spots.update(pointer);
    if (tilt) {
      tilt.aim(pointer);
      if (tilt.step(dt)) moving = true;
    }
    if (moving) request();
  }

  function request() {
    if (frame || !isLive() || document.visibilityState !== "visible") return;
    if (!lastTime || performance.now() - lastTime > 200) lastTime = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  }

  function configure() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (isLive()) {
      aura?.resize();
      request();
    } else {
      spots.clear();
      tilt?.flatten();
      aura?.paintStill();
    }
  }

  window.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.seen = true;
    pointer.inside = true;
    pointer.movedAt = performance.now();
    request();
  }, { passive: true });
  root.addEventListener("pointerleave", () => {
    pointer.inside = false;
    request();
  });
  window.addEventListener("scroll", () => { if (pointer.seen) request(); }, { passive: true });
  window.addEventListener("resize", () => {
    if (isLive()) {
      aura?.resize();
      request();
    } else {
      aura?.paintStill();
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") request(); });
  for (const query of [fine, still]) query.addEventListener?.("change", configure);
  const repaint = () => (isLive() ? request() : aura?.paintStill());
  darkScheme.addEventListener?.("change", repaint);
  new MutationObserver(repaint).observe(root, { attributes: true, attributeFilter: ["data-theme"] });

  configure();
}
