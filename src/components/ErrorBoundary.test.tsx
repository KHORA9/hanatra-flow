import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";

function Bomb({ fail }: { fail: boolean }) {
  if (fail) throw new Error("panel exploded");
  return <div>panel content</div>;
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    // React logs caught render errors; keep the test output readable.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders children while they are healthy", () => {
    render(
      <ErrorBoundary label="Terminal">
        <Bomb fail={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText("panel content")).toBeTruthy();
  });

  it("contains a throw and names the failing surface", () => {
    render(
      <ErrorBoundary label="Terminal">
        <Bomb fail />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Terminal stopped working/)).toBeTruthy();
    expect(screen.getByText(/panel exploded/)).toBeTruthy();
  });

  it("keeps sibling surfaces alive when one throws", () => {
    render(
      <div>
        <ErrorBoundary label="Terminal">
          <Bomb fail />
        </ErrorBoundary>
        <ErrorBoundary label="Chat">
          <Bomb fail={false} />
        </ErrorBoundary>
      </div>
    );
    expect(screen.getByText(/Terminal stopped working/)).toBeTruthy();
    expect(screen.getByText("panel content")).toBeTruthy();
  });

  it("offers a retry affordance instead of a dead panel", () => {
    render(
      <ErrorBoundary label="Chat">
        <Bomb fail />
      </ErrorBoundary>
    );
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
  });
});
