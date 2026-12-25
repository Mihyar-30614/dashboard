import { fireEvent, screen } from "@testing-library/react";

/** Opens the dropdown labelled `label` and clicks one of its options. */
export function pick(label: string, option: string) {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("option", { name: option }));
}
