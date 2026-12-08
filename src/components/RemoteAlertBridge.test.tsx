import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { RemoteAlertBridge } from "./RemoteAlertBridge";
import { useRadarStore } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";

beforeEach(() => {
  invokeMock.mockClear();
  useRadarStore.setState({ entries: {} });
  useWorkspaceStore.setState({ panels: [] });
});

describe("RemoteAlertBridge", () => {
  it("sends a compact Radar alert with the panel's title", async () => {
    useRadarStore.getState().report("panel-1", "needs-you", "Proceed? (y/n)", false);
    useWorkspaceStore.setState({
      panels: [{ id: "panel-1", title: "Build terminal" } as never],
    });

    render(<RemoteAlertBridge />);

    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("cmd_remote_report_alerts", {
        alerts: [
          {
            id: "panel-1",
            title: "Build terminal",
            state: "needs-you",
            detail: "Proceed? (y/n)",
            since: expect.any(Number),
          },
        ],
      });
    });
  });

  it("sends the updated feed when an alert is acknowledged", async () => {
    useWorkspaceStore.setState({
      panels: [{ id: "panel-1", title: "Build terminal" } as never],
    });
    useRadarStore.getState().report("panel-1", "error", "boom", false);
    render(<RemoteAlertBridge />);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    useRadarStore.getState().acknowledge("panel-1");

    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenLastCalledWith("cmd_remote_report_alerts", {
        alerts: [],
      });
    });
  });
});
