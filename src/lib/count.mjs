// "1 line", "2 lines": English counts that agree with their number. Chinese
// needs none of this, so callers pass the Chinese as it is.

/**
 * @param {number} n
 * @param {string} one the word for one
 * @param {string} [many] the word for several, when it is not `one` + "s"
 */
export function enCount(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
