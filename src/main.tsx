import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { installPerfProbe } from "@/lib/perf-probe";
import { ErrorBoundary } from "@/components/ErrorBoundary";

installPerfProbe();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary label="HANATRA Flow" variant="root">
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
