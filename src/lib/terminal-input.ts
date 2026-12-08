/**
 * Bridge from the Review room to a live terminal area.
 *
 * A terminal registers a sink once its WebSocket is open; the review composer
 * calls it with the batch text. Nothing is submitted — the operator still
 * reviews the text in the terminal and presses Enter.
 */
type Sink = (text: string) => boolean;

const sinks = new Map<string, Sink>();

export function registerTerminalInput(id: string, sink: Sink): () => void {
  sinks.set(id, sink);
  return () => {
    if (sinks.get(id) === sink) sinks.delete(id);
  };
}

/** Returns false when that area is not running (or its socket is closed). */
export function writeToTerminal(id: string, text: string): boolean {
  const sink = sinks.get(id);
  if (!sink) return false;
  // A newline in a PTY is Enter. Flatten the batch so it lands in the agent's
  // input line for the operator to review and send, never submitted by us.
  const safe = text.replace(/[\r\n]+/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  return sink(safe);
}
