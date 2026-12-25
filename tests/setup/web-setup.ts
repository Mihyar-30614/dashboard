import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);

(window as any).ResizeObserver = class ResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe(_target: Element) {
    this.cb([{ contentRect: { width: 400, height: 200 } } as ResizeObserverEntry], this);
  }
  unobserve() {}
  disconnect() {}
};

// jsdom has no layout, so every box measures 0x0 and ChartFill would draw no chart.
const measure = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element) {
  return this.classList.contains("chart-fill") ? new DOMRect(0, 0, 400, 200) : measure.call(this);
};
