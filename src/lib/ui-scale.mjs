// The interface size: the whole page is zoomed (CSS zoom on <html>), so text,
// spacing and controls grow together. A zoomed page is narrower than the
// window in its own pixels, so every layout decision (CSS breakpoints in
// styles.css, these helpers in scripts) uses that effective width.

/** Small, standard, large, extra large. */
export const UI_SCALES = [0.9, 1, 1.1, 1.25];

/** A stored size, or standard when it is not one of the four. */
export const cleanScale = (value) => (UI_SCALES.includes(value) ? value : 1);

/** The `data-ui-scale` of <html> the CSS breakpoints key on; none for standard. */
export const scaleAttribute = (scale) => (cleanScale(scale) === 1 ? null : String(Math.round(cleanScale(scale) * 100)));

/** The window's width in the zoomed page's own pixels. */
export const effectiveWidth = (windowWidth, scale) => Math.round((windowWidth / cleanScale(scale)) * 10) / 10;

/** A media query whose widths are meant for the zoomed page, in window pixels. */
export const scaledQuery = (query, scale) =>
  query.replace(/(\d+(?:\.\d+)?)px/g, (_, px) => `${Math.round(Number(px) * cleanScale(scale) * 10) / 10}px`);
