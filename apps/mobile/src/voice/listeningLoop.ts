/**
 * Keeps speech recognition running. Phone recognizers stop on their own after
 * a pause or an error, so this restarts them, backs off if they keep failing,
 * and gives up only when the microphone is not allowed. Pure logic with no
 * Expo imports so it can be unit tested in Node.
 */
export type LoopHandlers = {
  onResult: (text: string, isFinal: boolean) => void;
  /** The recognizer session finished (silence, timeout, or error). */
  onEnd: () => void;
  /** `code` is the recognizer's error code, for example "not-allowed". */
  onError: (code: string) => void;
};

export type LoopEngine = {
  setHandlers(handlers: LoopHandlers): void;
  startSession(): void;
  abort(): void;
};

export type LoopStatus = "stopped" | "listening" | "denied";

export type ListeningLoopOptions = {
  onTranscript: (text: string, isFinal: boolean) => void;
  onStatus?: (status: LoopStatus) => void;
  restartDelayMs?: number;
  /**
   * A partial phrase that has not changed for this long counts as finished.
   * In continuous mode iOS may not mark a result final until the session stops,
   * so without this a spoken command could wait forever.
   */
  settleMs?: number;
  maxDelayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

const FATAL_ERRORS = new Set(["not-allowed", "service-not-allowed", "language-not-supported"]);

export class ListeningLoop {
  private wanted = false;
  private failures = 0;
  private timer: unknown = null;
  private status: LoopStatus = "stopped";
  private settleTimer: unknown = null;
  private partial = "";
  /** Set after a phrase is used up, so the old session cannot repeat it. */
  private discarding = false;

  private readonly baseDelay: number;
  private readonly maxDelay: number;
  private readonly settleMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(
    private readonly engine: LoopEngine,
    private readonly options: ListeningLoopOptions
  ) {
    this.baseDelay = options.restartDelayMs ?? 250;
    this.maxDelay = options.maxDelayMs ?? 4000;
    this.settleMs = options.settleMs ?? 1200;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((id) => clearTimeout(id as never));

    engine.setHandlers({
      onResult: (text, isFinal) => {
        this.failures = 0;
        if (!this.wanted || this.discarding) return;
        if (isFinal) {
          this.cancelSettle();
        } else if (text !== this.partial) {
          // Only a change restarts the wait: iOS can resend the same partial.
          this.cancelSettle();
          this.partial = text;
          this.settleTimer = this.setTimer(() => this.settle(), this.settleMs);
        }
        this.options.onTranscript(text, isFinal);
      },
      onEnd: () => {
        this.cancelSettle();
        this.scheduleRestart();
      },
      onError: (code) => {
        if (FATAL_ERRORS.has(code)) {
          this.wanted = false;
          this.cancelTimer();
          this.cancelSettle();
          this.setStatus("denied");
          return;
        }
        // "no-speech", "network", "aborted"... Try again, a bit slower each time.
        if (code !== "aborted") this.failures += 1;
      },
    });
  }

  getStatus(): LoopStatus {
    return this.status;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.failures = 0;
    this.beginSession();
  }

  /**
   * Throws away what has been heard and starts a fresh session. Call this once
   * a phrase has been acted on, so it cannot be acted on twice.
   */
  reset(): void {
    if (!this.wanted) return;
    this.cancelSettle();
    this.discarding = true;
    this.engine.abort();
    this.scheduleRestart(); // in case the recognizer sends no "end" event
  }

  stop(): void {
    this.wanted = false;
    this.cancelSettle();
    this.cancelTimer();
    this.engine.abort();
    this.setStatus("stopped");
  }

  private beginSession(): void {
    if (!this.wanted) return;
    this.discarding = false;
    this.setStatus("listening");
    this.engine.startSession();
  }

  private scheduleRestart(): void {
    if (!this.wanted || this.timer !== null) return;
    const delay = Math.min(this.maxDelay, this.baseDelay * 2 ** this.failures);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.beginSession();
    }, delay);
  }

  private settle(): void {
    this.settleTimer = null;
    const text = this.partial;
    this.partial = "";
    if (!this.wanted || text === "") return;
    this.options.onTranscript(text, true);
    this.reset();
  }

  private cancelSettle(): void {
    if (this.settleTimer !== null) {
      this.clearTimer(this.settleTimer);
      this.settleTimer = null;
    }
    this.partial = "";
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private setStatus(status: LoopStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }
}
