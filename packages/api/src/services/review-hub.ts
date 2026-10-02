export type ReviewMessage =
  | { type: "event"; event: unknown }
  | { type: "status"; state: string }
  | { type: "error"; message: string }
  | { type: "comment"; commentId: string }
  | { type: "preview_url"; previewUrl: string | null }
  | { type: "preview_reload"; previewUrl: string | null };

export interface ReviewHub {
  subscribe(reviewId: string, listener: (message: ReviewMessage) => void): () => void;
  publish(reviewId: string, message: ReviewMessage): void;
  has(reviewId: string): boolean;
}

export function createReviewHub(): ReviewHub {
  const listeners = new Map<string, Set<(message: ReviewMessage) => void>>();
  return {
    subscribe(reviewId, listener) {
      let set = listeners.get(reviewId);
      if (!set) {
        set = new Set();
        listeners.set(reviewId, set);
      }
      set.add(listener);
      return () => {
        const current = listeners.get(reviewId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(reviewId);
      };
    },
    publish(reviewId, message) {
      const set = listeners.get(reviewId);
      if (!set) return;
      for (const listener of set) {
        try {
          listener(message);
        } catch {
          // A failing listener must not block delivery to the others.
        }
      }
    },
    has(reviewId) {
      return listeners.has(reviewId);
    },
  };
}
