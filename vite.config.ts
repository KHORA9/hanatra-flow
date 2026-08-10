import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // React 19 removed react-dom/test-utils' act; @testing-library/react
      // imports it from there. Point it at React 19's canonical act so
      // render() works under jsdom (requires deps.inline for RTL so Vite's
      // resolver applies this to its require()).
      "react-dom/test-utils": path.resolve(__dirname, "./src/test-utils-act.ts"),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom"],
          zustand: ["zustand"],
          "framer-motion": ["framer-motion"],
          "syntax-highlighter": ["react-syntax-highlighter"],
          markdown: ["react-markdown"],
          xterm: ["@xterm/xterm", "@xterm/addon-fit"],
          "lucide-icons": ["lucide-react"],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    // React 19.2 + @testing-library/react: RTL resolves React.act, which only
    // exists in development builds of react. Force development React for tests
    // so render() works under jsdom (production react's test-utils act is a
    // no-op stub).
    env: {
      NODE_ENV: "development",
    },
  },
});
