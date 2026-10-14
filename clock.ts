/** Time, as the plugin reads it: the real clock, or the tests' fake one. */

export type Clock = { now(): number; timer(fn: () => void, ms: number): () => void };

export const realClock: Clock = {
  now: () => Date.now(),
  timer: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};
