// ─── Attendees list fetch: only the latest request may update the page ─────
//
// Changing filters quickly (e.g. "Clear all" then a filter) starts two list
// requests back to back. Replies can arrive in either order, so each new load
// aborts the previous one, and a reply or failure from any request that is no
// longer the latest is dropped. Only the latest request ends `loading`.

export interface StudentsListReply<Row = unknown, Page = unknown> {
  data?: Row[];
  pagination?: Page | null;
}

export interface StudentsLoaderDeps<Row = unknown, Page = unknown> {
  fetch: typeof fetch;
  /** A load began: show the spinner, clear the old error. */
  onStart: () => void;
  /** The latest request's reply. */
  onData: (json: StudentsListReply<Row, Page>) => void;
  /** The latest request failed (never called for an aborted request). */
  onError: (message: string) => void;
  /** The latest request finished, with data or an error. */
  onSettled: () => void;
}

export function createStudentsLoader<Row = unknown, Page = unknown>(
  deps: StudentsLoaderDeps<Row, Page>,
) {
  let current: AbortController | null = null;

  async function load(qs: string): Promise<void> {
    current?.abort();
    const mine = new AbortController();
    current = mine;
    const isLatest = () => current === mine && !mine.signal.aborted;

    deps.onStart();
    try {
      const res = await deps.fetch(`/api/admin/students?${qs}`, { signal: mine.signal });
      if (!res.ok) throw new Error(`${res.status}`);
      const json = (await res.json()) as StudentsListReply<Row, Page>;
      if (!isLatest()) return;
      deps.onData(json);
    } catch (err) {
      // An aborted request rejects with AbortError: not an error to show.
      if (!isLatest()) return;
      deps.onError(err instanceof Error ? err.message : "Failed to load students.");
    } finally {
      if (isLatest()) {
        current = null;
        deps.onSettled();
      }
    }
  }

  /** Abort the request in flight (page unmounted). */
  function cancel(): void {
    current?.abort();
    current = null;
  }

  return { load, cancel };
}
