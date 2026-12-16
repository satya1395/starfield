import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => cleanup());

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

// jsdom lacks a few DOM APIs that Radix primitives touch.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.setPointerCapture = vi.fn();
Element.prototype.releasePointerCapture = vi.fn();
