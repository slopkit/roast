export interface FeedbackOptions {
  /** Address of the Roast server. The page's policy has to allow requests to it. */
  apiUrl: string;
  /** The project there. Its allowed origins have to name the page's own. */
  projectId: string;
  /** A production token of that project. Asked again for each change request. */
  getToken(): Promise<string>;
  /** Who comments. Without a name the form asks for one. */
  name?: string;
  /** Markup with styles for the shadow root, such as a `<link>`. */
  styles?: string;
  /** Called when somebody begins to comment (true) and when they are done. */
  onChange?(busy: boolean): void;
}

export interface Feedback {
  /** Lets somebody choose what on the page their comment is about. */
  start(): Promise<void>;
  stop(): void;
  isBusy(): boolean;
}

/**
 * Comments on the page somebody is looking at, sent with a picture of it.
 *
 * It renders `vk-button`, `vk-input` and `vk-textarea` of `@slopkit/ui`, which
 * the page has to define. Its colours are the `--vk-*` properties, and
 * `#slopkit-roast-root` can have its own.
 */
export function createFeedback(options: FeedbackOptions): Feedback;
