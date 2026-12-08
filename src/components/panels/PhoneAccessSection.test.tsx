import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  (globalThis as { window?: { __TAURI_INTERNALS__?: unknown } }).window ??= {};
  (globalThis as { window: { __TAURI_INTERNALS__?: unknown } }).window.__TAURI_INTERNALS__ = {};
  return { invoke: vi.fn() };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));

import { PhoneAccessSection } from "./PhoneAccessSection";

const phone = "http://100.64.0.2:19475/remote#t=phone-token";
const head = "http://100.64.0.2:19475/head#t=head-token";

describe("PhoneAccessSection", () => {
  beforeEach(() => {
    h.invoke.mockReset();
    h.invoke.mockResolvedValue({
      enabled: true,
      url: phone,
      head_url: head,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    delete (globalThis as { window?: { __TAURI_INTERNALS__?: unknown } }).window
      ?.__TAURI_INTERNALS__;
  });

  it("shows the head link separately and opens it", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<PhoneAccessSection />);

    expect(await screen.findByDisplayValue(phone)).toBeInTheDocument();
    expect(screen.getByDisplayValue(head)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Open head mode"));
    await waitFor(() => expect(open).toHaveBeenCalledWith(head, "_blank", "noopener,noreferrer"));
  });

  it("does not offer a head link when the backend has not supplied one", async () => {
    h.invoke.mockResolvedValue({
      enabled: true,
      url: phone,
      head_url: null,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
    render(<PhoneAccessSection />);

    expect(await screen.findByDisplayValue(phone)).toBeInTheDocument();
    expect(screen.getByLabelText("Open head mode")).toBeDisabled();
    expect(screen.getByLabelText("Copy head mode link")).toBeDisabled();
  });
});
