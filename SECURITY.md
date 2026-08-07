# Security

HANATRA Flow is a local-first desktop overlay. Its loopback plane is a
deliberate attack surface, so it is hardened by construction:

## Guarantees

- **Loopback authentication**: every HTTP + WebSocket request to the API
  plane requires a per-process session token, minted at startup and handed to
  the UI only over Tauri IPC — never over HTTP.
- **Provider keys are write-only**: the backend never returns a stored
  credential over HTTP or IPC. Settings shows only `is_set`.
- **No shell endpoint**: the unauthenticated `/api/v1/exec` was removed;
  interactive commands go through the PTY WebSocket, which requires the
  session token and a same-origin WebView.
- **Child webviews are allow-listed**: only http(s) + a seeded host list
  (chat.z.ai, Qwen, DeepSeek, YouTube, Google, docs.rs); `cmd_webview_allow_host`
  is restricted to the main webview.
- **CSP**: real Content-Security-Policy with object-src none, narrowed asset
  protocol scope, self-hosted fonts (no CDN).
- **Constant-time token comparison** on the loopback plane.

## Reporting a vulnerability

Open an issue (private until triaged) or contact HANATRA LIMITED directly.
Please include the affected version and a minimal repro.

## Local threat model

- A visited web page cannot reach the loopback API: CORS allows only the app
  origins and the WS checks Origin.
- A local process cannot forge the session token: it is 64 random hex chars,
  never written to disk.

