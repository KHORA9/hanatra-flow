import "@testing-library/jest-dom";
// React 19.2 + @testing-library/react 16.3.2:
// RTL's act-compat does `typeof React.act === 'function' ? React.act :
// DeprecatedReactTestUtils.act`. react 19.2's module has no `act` export, and
// its react-dom/test-utils.act is a throwing stub. Patch `act` onto the real
// react module's exports so RTL resolves React.act (the canonical React 19
// act), and set IS_REACT_ACT_ENVIRONMENT so React's internal act runs.
import * as React from "react";
import { act } from "react";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// ESM namespace objects are frozen under Vitest, so only patch when React
// genuinely lacks `act` (development React 19 already exports it).
if (typeof (React as unknown as Record<string, unknown>).act !== "function") {
  try {
    (React as unknown as Record<string, unknown>).act = act;
  } catch {
    /* frozen namespace — RTL will fall back to its own resolution */
  }
}

// Fake the Tauri runtime BEFORE any module computes `IS_TAURI` at import time,
// so api.ts's session-token path works in jsdom tests.
if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      if (cmd === "cmd_api_token") return "test-token";
      if (cmd === "cmd_api_port") return 19474;
      throw new Error(`unexpected invoke ${cmd}`);
    },
    transformCallback: () => {},
  };
}

