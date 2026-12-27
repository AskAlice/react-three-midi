// How the elements find the <midi-player> they belong to, and stay on it while the page changes.
import type { MidiPlayer } from '../midi';

/** A `<midi-player>` element, as far as the other elements use it. */
export type PlayerElement = HTMLElement & { getPlayer(): Promise<MidiPlayer> };

/** As much of a node as the lookups read, so that they can be tried on stand-ins without a browser. */
interface TreeNode {
  getRootNode(): unknown;
  closest?(selector: string): unknown;
}

interface TreeRoot {
  /** Set on a shadow root: the element it belongs to. */
  host?: TreeNode;
  querySelector?(selector: string): unknown;
}

/**
 * What a CSS selector finds for an element: looked for in the element's own tree first and then,
 * when that tree is a shadow root, in each tree around it, out to the document. A selector cannot
 * see into a shadow root or out of one, so one lookup in the document would miss a target that
 * sits next to the element inside a component.
 */
export function queryAround(host: TreeNode, selector: string): Element | null {
  for (let node: TreeNode | undefined = host; node; ) {
    const root = node.getRootNode() as TreeRoot;
    const found = root.querySelector?.(selector);
    if (found) return found as Element;
    node = root.host;
  }
  return null;
}

/**
 * The `<midi-player>` element a component belongs to: the one its `player` selector finds, or
 * without a selector the nearest one around it. A component rendered inside another component's
 * shadow root is still inside the player that component is in, so the search goes on from the
 * shadow root's host.
 */
export function findPlayerElement(host: TreeNode, selector?: string): PlayerElement | null {
  if (selector) return queryAround(host, selector) as PlayerElement | null;
  for (let node: TreeNode | undefined = host; node; ) {
    const found = node.closest?.('midi-player');
    if (found) return found as PlayerElement;
    node = (node.getRootNode() as TreeRoot).host;
  }
  return null;
}

/** What a component says when it has no player. */
export function missingPlayer(host: { localName: string }): Error {
  return new Error(
    `<${host.localName}> needs a <midi-player>: put it inside one, or set its "player" attribute to a CSS selector that finds one.`,
  );
}

/** For components that look for their player without blocking their own load. */
export function reportMissingPlayer(error: unknown): void {
  console.error(error);
}

/** The player of a `<midi-player>` element, once the element has been defined. */
export async function playerOf(element: PlayerElement): Promise<MidiPlayer> {
  await customElements.whenDefined('midi-player');
  return element.getPlayer();
}

const watchers = new Set<() => void>();

/**
 * For `<midi-player>`, when it has entered or left the document: the components that are
 * following a player look again. One that points at its player with a selector is not moved
 * when the player is, so nothing else would tell it.
 */
export function playersChanged(): void {
  for (const watcher of [...watchers]) watcher();
}

/**
 * Keeps a component on the player it belongs to. `found` is called once the player is there,
 * and again when the lookup arrives at another `<midi-player>` than before: the first one was
 * replaced, or it was added after the component. `lost` is called when there is none, or none
 * any more, with the reason to show. Returns the function that stops all of this.
 */
export function followPlayer(
  host: HTMLElement,
  selector: string | undefined,
  found: (player: MidiPlayer, element: PlayerElement) => void,
  lost: (error: Error) => void,
): () => void {
  let element: PlayerElement | null | undefined; // undefined: not looked for yet
  let run = 0;
  let report: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    const next = findPlayerElement(host, selector);
    if (next === element) return;
    const first = element === undefined;
    element = next;
    const mine = ++run;
    clearTimeout(report);
    if (!next) {
      const error = missingPlayer(host);
      // Written to the console when the component starts out without a player and still has
      // none a moment later, which is a mistake in the page. A player that is added in the same
      // turn is not one, and neither is a player that was taken away.
      if (first) report = setTimeout(() => reportMissingPlayer(error));
      lost(error);
      return;
    }
    playerOf(next).then(
      (player) => {
        if (mine === run) found(player, next);
      },
      (error) => {
        if (mine !== run) return;
        reportMissingPlayer(error);
        lost(error instanceof Error ? error : new Error(String(error)));
      },
    );
  };
  look();
  watchers.add(look);
  return () => {
    run++;
    clearTimeout(report);
    watchers.delete(look);
  };
}

/** A node and everything around it, innermost first, out through shadow roots to the document. */
export function ancestors(node: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let at = node as { parentNode?: unknown; host?: unknown } | null | undefined; at; ) {
    chain.push(at);
    at = (at.parentNode ?? at.host) as typeof at;
  }
  return chain;
}
