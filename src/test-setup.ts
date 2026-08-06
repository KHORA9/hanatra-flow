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
(React as unknown as Record<string, unknown>).act = act;
