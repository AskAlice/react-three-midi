// Types for livecode.js, for the examples that are written in TypeScript.

export interface LiveName {
  name: string;
  about: string;
}

export interface LiveCodeOptions {
  /** The code to start from. */
  code: string;
  /**
   * Called before every run. `values` are the names the code can use; `dispose` undoes the run.
   * The code also gets `onCleanup(fn)`, for what it has to undo itself: `fn` is called before the next run.
   */
  start(tools: { report(error: unknown): void }): { values: Record<string, unknown>; dispose?(): void };
  title?: string;
  /** One line above the editor. What does not fit is cut off; on a narrow screen it takes a second line instead. */
  intro?: string;
  /** What the code can use. Listed under the editor, folded away until asked for. `onCleanup` is added to them. */
  names?: LiveName[];
  /** Other versions to try, offered as buttons. */
  presets?: { label: string; code: string }[];
  /**
   * Remembers edits in this browser under this key (and, under the key with ":running:" and a name
   * of the tab's own added, that one is running there). An edit whose last run did not end is shown
   * but not run until the visitor presses Run, and a page opened with "?reset" or "#reset" in its
   * address forgets the edit.
   */
  storageKey?: string;
  /** Whether the panel starts open. Default false. */
  open?: boolean;
  /** Where the panel and its button go, as its first children. Default `document.body`. */
  parent?: HTMLElement;
  /** Milliseconds of quiet after a keystroke before running. Default 350. */
  delay?: number;
}

export interface LiveCode {
  readonly element: HTMLElement;
  /** The button that opens the panel; move it into your own toolbar if you like. */
  readonly toggle: HTMLButtonElement;
  /** Resolves once the first run has started (or failed to). */
  readonly ready: Promise<void>;
  /** The text in the editor. */
  readonly code: string;
  /** The text that is running; differs from `code` while there is an error. */
  readonly applied: string;
  /** Replaces the text and runs it, as if the visitor had typed it. */
  setCode(code: string): Promise<void>;
  /**
   * Runs the code again, for a page whose scene has changed under it. An edit that is held back
   * because its last run did not end stays held back: the original code starts over instead.
   */
  run(): Promise<void>;
  open(): void;
  close(): void;
  /** Stops the code and removes the panel. */
  dispose(): void;
}

export interface LiveStage {
  /** What the code can use besides `player`. */
  names: LiveName[];
  /** Those things, by name. Called for every run. */
  values(): Record<string, unknown>;
  /** Puts the scene back to rest. Called before and after every run. */
  reset?(): void;
}

export function createLiveCode(options: LiveCodeOptions): LiveCode;
/** `player` is a MidiPlayer of either library; the code sees a scope of it under the name `player`. */
export function attachLiveCode(player: object, stage: LiveStage, options: Omit<LiveCodeOptions, 'names' | 'start'>): LiveCode;
export function highlight(source: string, names?: Set<string>): string;
export function describeError(error: unknown): string;
