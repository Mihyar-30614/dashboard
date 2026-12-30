import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import Thread from "../../../web/src/analytics/thread/Thread";
import type { QA } from "../../../web/src/analytics/types";

const turn = (id: string): QA => ({
  id,
  question: id,
  answer: "",
  sql: null,
  data: [],
  count: 0,
  warnings: null,
  related: null,
  query_id: null,
  defaultTab: "table",
});

const history = [turn("a"), turn("b")];
const thread = (pendingId: string | null) => (
  <Thread history={history} pendingId={pendingId} renderTurn={(qa) => qa.question} empty={null} />
);

const original = Element.prototype.scrollIntoView;
const scroll = vi.fn();
beforeEach(() => {
  scroll.mockClear();
  Element.prototype.scrollIntoView = scroll;
});
afterEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = original;
});

test("scrolls to the newest turn again when its answer arrives", () => {
  const { rerender } = render(thread("b"));
  scroll.mockClear();
  rerender(thread(null));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll.mock.instances[0]).toHaveProperty("textContent", "b");
});

test("stays put when an earlier turn is run again", () => {
  const { rerender } = render(thread(null));
  scroll.mockClear();
  rerender(thread("a"));
  rerender(thread(null));
  expect(scroll).not.toHaveBeenCalled();
});
