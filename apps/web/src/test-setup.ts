import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./mocks/server";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

// jsdom lacks these; Radix and cmdk call them.
if (!("ResizeObserver" in globalThis)) {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: RO });
}
Element.prototype.scrollIntoView ??= () => {};
// The theme asks for the system's colour scheme; jsdom has none to give, so it is always light.
window.matchMedia ??= (media: string) =>
  Object.assign(new EventTarget(), {
    media,
    matches: false,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  });
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Object.defineProperty(window, "scrollTo", { value: () => {}, writable: true });

// Floating UI asks `el.matches(":popover-open")` and `el.matches(":modal")` on every
// positioning pass (isTopLayer). jsdom implements neither pseudo-class natively, so nwsapi's
// resolver falls back to `matchesNative`, which is jsdom's `Element.matches` — nwsapi again.
// It recurses until the stack overflows, swallows the RangeError in its own try/catch and
// answers false, ~240 ms later. A Radix popover positions ~23 times as it opens, which is the
// ~5 s mount that made the Picker tests time out on loaded CI runners.
//
// Cut the recursion where it starts: a re-entrant `matches` for the same element and the same
// selector can only be nwsapi asking itself, and the answer it eventually arrives at is always
// false. Everything else delegates untouched, and none of this exists outside jsdom.
const nativeMatches = Element.prototype.matches;
const matchesInFlight = new WeakMap<Element, Set<string>>();
Element.prototype.matches = function matches(this: Element, selector: string): boolean {
  let pending = matchesInFlight.get(this);
  if (pending?.has(selector)) return false;
  if (!pending) {
    pending = new Set();
    matchesInFlight.set(this, pending);
  }
  pending.add(selector);
  try {
    return nativeMatches.call(this, selector);
  } finally {
    pending.delete(selector);
  }
};
