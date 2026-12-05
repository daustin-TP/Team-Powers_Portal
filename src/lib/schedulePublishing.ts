type Publication = { revision: number; current: boolean; created: boolean };
type PublishResult = { data: Publication | null; error: { code?: string; message: string } | null; status: number };
type PendingPublication = { id: string; schedule: string };

function readPending(key: string): PendingPublication | undefined {
  try {
    const pending = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    if (typeof pending?.id === "string" && typeof pending?.schedule === "string") return pending;
  } catch { /* Publishing still works when storage is unavailable. */ }
}

function savePending(key: string, pending?: PendingPublication) {
  try {
    if (pending) window.sessionStorage.setItem(key, JSON.stringify(pending));
    else window.sessionStorage.removeItem(key);
  } catch { /* The current session can still retry using memory. */ }
}

export function createSchedulePublisher() {
  const pendingByWeek = new Map<string, PendingPublication>();
  const inFlight = new Set<string>();

  return async function publish(
    key: string,
    schedule: string,
    send: (requestId: string, includeSnapshot: boolean, signal: AbortSignal) => PromiseLike<PublishResult>,
  ) {
    if (inFlight.has(key)) return { kind: "duplicate" } as const;
    inFlight.add(key);
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(schedule));
      const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const pending = pendingByWeek.get(key) ?? readPending(key) ?? { id: crypto.randomUUID(), schedule: fingerprint };
      pendingByWeek.set(key, pending);
      savePending(key, pending);
      const clearPending = () => {
        pendingByWeek.delete(key);
        savePending(key);
      };

      for (let attempt = 0; attempt < 2; attempt++) {
        let result: PublishResult;
        try {
          result = await send(pending.id, pending.schedule === fingerprint, AbortSignal.timeout(12000));
        } catch {
          continue;
        }
        if (!result.error && result.data) {
          clearPending();
          return { kind: "published", publication: result.data } as const;
        }
        const code = result.error?.code;
        if (code === "PT409") {
          clearPending();
          return { kind: result.error?.message === "schedule_publish_archived" ? "archived" : "stale" } as const;
        }
        if (code === "42501" || result.status === 401 || result.status === 403) {
          clearPending();
          return { kind: "forbidden" } as const;
        }
        if (result.status !== 0 && result.status < 500 && ![408, 429].includes(result.status) && !["40001", "40P01", "57014"].includes(code ?? "")) break;
      }
      return { kind: "unconfirmed" } as const;
    } finally {
      inFlight.delete(key);
    }
  };
}
