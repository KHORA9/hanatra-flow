import { useCallback, useEffect, useRef, useState } from "react";
import { tasksApi, type ChangedFile } from "@/lib/tasks";

interface TaskChangesState {
  changes: ChangedFile[];
  loading: boolean;
  error: string | null;
  truncated: boolean;
}

const EMPTY: TaskChangesState = { changes: [], loading: false, error: null, truncated: false };

/**
 * One owner for a task's base-aware change list.
 *
 * `refreshToken` is the task-store's status version: it changes on every git
 * status read, so the panel's Refresh button cannot leave the Review tab stale.
 * `reload()` does the same from inside the Review room.
 */
export function useTaskChanges(taskId: string | null, refreshToken: unknown) {
  const [state, setState] = useState<TaskChangesState>(EMPTY);
  const [version, setVersion] = useState(0);
  const stateTask = useRef<string | null>(null);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!taskId) {
      stateTask.current = null;
      setState(EMPTY);
      return;
    }
    let cancelled = false;
    // Never show the previous task's files while the new read is in flight.
    const switched = stateTask.current !== taskId;
    stateTask.current = taskId;
    setState((s) => (switched ? { ...EMPTY, loading: true } : { ...s, loading: true, error: null }));
    tasksApi
      .changes(taskId)
      .then((result) => {
        if (!cancelled) {
          setState({
            changes: result.files,
            loading: false,
            error: null,
            truncated: result.truncated,
          });
        }
      })
      .catch((e) => {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: String(e) }));
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, refreshToken, version]);

  return { ...state, reload };
}
