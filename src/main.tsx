import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { installPerfProbe } from "@/lib/perf-probe";

installPerfProbe();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
