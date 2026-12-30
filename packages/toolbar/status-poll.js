const POLL_MS = 5000;

/**
 * Keeps the review status current. There is one timer, and it is set when a
 * request ends, so a slow server is never asked twice at once by the timer. A
 * hidden tab asks nothing and catches up when it becomes visible.
 *
 * `refresh()` always asks again, also while a poll is on its way: after an
 * approval or a merge the older answer is out of date, so it is dropped.
 */
export function createStatusPoll({ load, onStatus, onError, isFinal, ...options }) {
  const doc = options.document ?? document;
  const timers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  let timer;
  let polling = false;
  let loading = false;
  let turn = 0;

  async function refresh() {
    timers.clearTimeout(timer);
    const mine = ++turn;
    loading = true;
    try {
      const status = await load();
      if (mine !== turn) return;
      if (isFinal(status)) polling = false;
      onStatus(status);
    } catch (error) {
      if (mine === turn) onError(error);
    } finally {
      if (mine === turn) {
        loading = false;
        if (polling && !doc.hidden) timer = timers.setTimeout(refresh, POLL_MS);
      }
    }
  }

  doc.addEventListener("visibilitychange", () => {
    if (doc.hidden) {
      timers.clearTimeout(timer);
    } else if (polling && !loading) {
      refresh();
    }
  });

  return {
    refresh,
    async start() {
      polling = true;
      if (!doc.hidden) await refresh();
    },
    stop() {
      timers.clearTimeout(timer);
      polling = false;
      loading = false;
      turn += 1;
    },
  };
}
