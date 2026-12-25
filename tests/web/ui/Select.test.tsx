import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import Select from "@/ui/Select";

const PEOPLE = Array.from({ length: 30 }, (_, i) => ({
  value: String(i),
  label: `user${i}@example.com`,
  hint: i === 12 ? "Ada Lovelace" : undefined,
}));
const FEW = ["number", "line", "bar"].map((v) => ({ value: v, label: v }));

function setup(options = PEOPLE as Array<{ value: string; label: string; hint?: string }>, value = "3") {
  const onChange = vi.fn();
  const onOuterKey = vi.fn();
  render(
    <div onKeyDown={onOuterKey}>
      <Select aria-label="Pick" value={value} options={options} onChange={onChange} />
    </div>,
  );
  const trigger = screen.getByRole("combobox", { name: "Pick" });
  return { onChange, onOuterKey, trigger };
}
const active = () => document.querySelector(".select-pop__option.is-active")?.textContent;

describe("Select", () => {
  it("shows the chosen option and opens on it", () => {
    const { trigger } = setup();
    expect(trigger).toHaveTextContent("user3@example.com");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getAllByRole("option")).toHaveLength(30);
    expect(active()).toBe("user3@example.com");
  });

  it("sorts by label, numbers by size, with pinned options first", () => {
    const { trigger } = setup(
      [
        ...["user10", "Bob", "user2", "alice"].map((v) => ({ value: v, label: v })),
        { value: "all", label: "Everyone", pinned: true },
      ] as typeof FEW,
      "all",
    );
    fireEvent.click(trigger);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Everyone", "alice", "Bob", "user2", "user10",
    ]);
  });

  it("searches labels and hints, then picks with Enter", () => {
    const { trigger, onChange } = setup();
    fireEvent.click(trigger);
    const search = screen.getByPlaceholderText("Search 30 options");
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "lovelace user12" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("12");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("says when nothing matches and Enter picks nothing", () => {
    const { trigger, onChange } = setup();
    fireEvent.click(trigger);
    const search = screen.getByPlaceholderText("Search 30 options");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByRole("status")).toHaveTextContent("Nothing matches “zzz”.");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves with the arrow keys and wraps", () => {
    const { trigger, onChange } = setup(FEW, "number");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(active()).toBe("bar");
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("bar");
  });

  it("leaves short lists without a search box and jumps by typing", () => {
    const { trigger } = setup(FEW, "number");
    fireEvent.click(trigger);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByPlaceholderText(/search/i)).toBeNull();
    fireEvent.keyDown(trigger, { key: "b" });
    expect(active()).toBe("bar");
  });

  it("closes on Escape without closing what is around it", () => {
    const { trigger, onOuterKey, onChange } = setup();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByPlaceholderText("Search 30 options"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onOuterKey).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes on a press outside", () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
