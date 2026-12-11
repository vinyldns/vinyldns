import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ZoneChangeErrorModal } from "../../../components/modals/ZoneChangeErrorModal";

describe("<ZoneChangeErrorModal />", () => {
  it("renders nothing when closed", () => {
    render(
      <ZoneChangeErrorModal isOpen={false} message="boom" onClose={vi.fn()} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the error message in a dialog", () => {
    render(<ZoneChangeErrorModal isOpen message="boom" onClose={vi.fn()} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Zone Change Error")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
  });

  it("calls onClose from the Close button and Escape key", () => {
    const onClose = vi.fn();
    render(<ZoneChangeErrorModal isOpen message="boom" onClose={onClose} />);
    fireEvent.click(screen.getAllByRole("button", { name: /^close$/i })[0]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
