// The five-scene showcase: tabs that swap which scene panel is visible.
// Every panel sits in the same grid cell (see .scene in styles.css), so the
// deck keeps the height of the tallest one and switching never moves the page.
export function initScenes(root) {
  const tabs = [...root.querySelectorAll("[data-scene]")];
  const panels = [...root.querySelectorAll("[data-scene-panel]")];
  if (!tabs.length || !panels.length) return;

  function select(name, focus) {
    for (const tab of tabs) {
      const on = tab.dataset.scene === name;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      if (on && focus) tab.focus();
    }
    for (const panel of panels) {
      panel.classList.toggle("is-active", panel.dataset.scenePanel === name);
    }
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => select(tab.dataset.scene, false));
    tab.addEventListener("keydown", (event) => {
      const last = tabs.length - 1;
      const next = {
        ArrowRight: index === last ? 0 : index + 1,
        ArrowLeft: index === 0 ? last : index - 1,
        Home: 0,
        End: last,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(tabs[next].dataset.scene, true);
    });
  }

  // A link such as /#scene-interview opens straight on that scene.
  const linked = panels.find((panel) => `#${panel.id}` === location.hash);
  if (linked) select(linked.dataset.scenePanel, false);
}
