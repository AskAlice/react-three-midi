/** The decisions the elements make, tested without a browser. What they do in one is checked on the built example pages. */
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { Components } from '../src/components';
import { MidiGate } from '../src/components/midi-gate/midi-gate';
import { MidiPads } from '../src/components/midi-pads/midi-pads';
import { MidiPianoRoll } from '../src/components/midi-piano-roll/midi-piano-roll';
import { MidiPlayerComponent } from '../src/components/midi-player/midi-player';
import { MidiTransport } from '../src/components/midi-transport/midi-transport';
import {
  barBeat,
  barLines,
  beatGrid,
  claimKey,
  countdown,
  firstBeatFrom,
  gateView,
  nearestToFocus,
  nextNote,
  positionText,
  readPads,
  reloadPlan,
  seekByKey,
  seekStep,
  showsHint,
  unreadableMidi,
  usesSpace,
  type Reloaded,
} from '../src/components/shared';
import type { MidiPlayer } from '../src/midi';
import { createTempoMap } from '../src/midi/tempo';
import { ancestors, findPlayerElement, followPlayer, playersChanged, queryAround } from '../src/utils/link';
import { playerStore } from '../src/utils/player';
import { beat, builtIn, manual, withMedia } from './harness';
import { END, smf } from './smf';

// The elements are Stencil classes. Outside its compiler the decorators do not exist, so they are
// stood in for: `@Watch` keeps a list of what to call when a property is set (see `setProp`),
// the others do nothing, and `h` hands back what it was asked to draw (see `drawn`). That is
// enough to run an element's own logic on a real player.
const stencil = vi.hoisted(() => ({ watchers: new Map<object, Array<[string, string]>>() }));
vi.mock('@stencil/core', () => {
  const nothing = () => () => {};
  return {
    Component: nothing,
    Element: nothing,
    Event: nothing,
    Listen: nothing,
    Method: nothing,
    Prop: nothing,
    State: nothing,
    Watch: (prop: string) => (proto: object, method: string) => {
      stencil.watchers.set(proto, [...(stencil.watchers.get(proto) ?? []), [prop, method]]);
    },
    h: (tag: unknown, props: unknown, ...children: unknown[]) => ({ tag, props, children }),
    Host: 'host',
    // What @stencil/store asks for: nothing is being rendered here.
    getRenderingRef: () => null,
    forceUpdate: () => {},
  };
});

/** Sets a property the way Stencil does: the new value first, then the element's watchers of it. */
function setProp(element: object, prop: string, value: unknown): void {
  const target = element as Record<string, unknown>;
  const previous = target[prop];
  target[prop] = value;
  for (const [watched, method] of stencil.watchers.get(Object.getPrototypeOf(element)) ?? []) {
    if (watched === prop) (target[method] as (...values: unknown[]) => void)(value, previous, prop);
  }
}

/** Every piece of text in what an element's `render()` returned, in order. */
function drawn(tree: unknown): string[] {
  if (typeof tree === 'string' || typeof tree === 'number') return [String(tree)];
  if (Array.isArray(tree)) return tree.flatMap(drawn);
  return tree && typeof tree === 'object' ? drawn((tree as { children?: unknown }).children) : [];
}

/** Lets promises that are ready run: a load that has its bytes, a lookup that has its player. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * As much of a DOM as the lookups walk: elements with parents and children, and shadow roots that
 * hang off a host. Selectors are a tag name or `#id`.
 */
class Node {
  parentNode: Node | null = null;
  /** Set on a shadow root. */
  host?: Node;
  shadowRoot?: Node;
  readonly children: Node[] = [];
  constructor(
    readonly localName: string,
    readonly id = '',
  ) {}
  append(...nodes: Node[]): this {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
    return this;
  }
  remove(): void {
    const siblings = this.parentNode?.children;
    siblings?.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  attachShadow(): Node {
    const root = new Node('#shadow-root');
    root.host = this;
    return (this.shadowRoot = root);
  }
  getRootNode(): Node {
    let at: Node = this;
    while (at.parentNode) at = at.parentNode;
    return at;
  }
  matches(selector: string): boolean {
    return selector === this.localName || (this.id !== '' && selector === `#${this.id}`);
  }
  closest(selector: string): Node | null {
    for (let at: Node | null = this; at; at = at.parentNode) if (at.matches(selector)) return at;
    return null;
  }
  /** Like the real one, it does not look into shadow roots. */
  querySelector(selector: string): Node | null {
    for (const child of this.children) {
      const found = child.matches(selector) ? child : child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  /** Like the real one for two nodes of one tree: 4 when `other` comes later in the page, 2 when it comes earlier. */
  compareDocumentPosition(other: Node): number {
    const fromRoot = (node: Node): Node[] => (node.parentNode ? [...fromRoot(node.parentNode), node] : [node]);
    const mine = fromRoot(this);
    const theirs = fromRoot(other);
    if (other === this || mine[0] !== theirs[0]) return 0;
    let depth = 0;
    while (mine[depth] === theirs[depth]) depth++;
    // One holds the other: what is inside comes after what it is in.
    if (depth === mine.length) return 4;
    if (depth === theirs.length) return 2;
    const siblings = mine[depth - 1].children;
    return siblings.indexOf(mine[depth]) < siblings.indexOf(theirs[depth]) ? 4 : 2;
  }
}

/** What the elements ask the browser about a tree, answered for the stand-in nodes. */
function browserTree(): void {
  vi.stubGlobal(
    'Node',
    class {
      static readonly DOCUMENT_POSITION_PRECEDING = 2;
      static readonly DOCUMENT_POSITION_FOLLOWING = 4;
    },
  );
  vi.stubGlobal(
    'ShadowRoot',
    class {
      static [Symbol.hasInstance](node: { host?: unknown } | null): boolean {
        return node?.host !== undefined;
      }
    },
  );
}

/** Custom elements count as defined, so that a lookup hands over its player at once. */
const elementsDefined = (): void => void vi.stubGlobal('customElements', { whenDefined: async () => {} });

/** A stand-in `<midi-player>` element around a real player. */
const playerElement = (id: string, player: MidiPlayer): Node => Object.assign(new Node('midi-player', id), { getPlayer: async () => player });

/** One thing an element's `render()` asked to be drawn. */
interface Drawn {
  tag: unknown;
  props: Record<string, unknown> | null;
  children: unknown[];
}

/** Everything with a tag name in what an element's `render()` returned, in order. */
function parts(tree: unknown, tag: string): Drawn[] {
  if (Array.isArray(tree)) return tree.flatMap((child) => parts(child, tag));
  if (!tree || typeof tree !== 'object') return [];
  const drawing = tree as Drawn;
  return [...(drawing.tag === tag ? [drawing] : []), ...parts(drawing.children, tag)];
}

/** Calls a handler of something that was drawn, as the browser would on an event. */
const fire = (drawing: Drawn, handler: string, ...values: unknown[]): unknown =>
  (drawing.props?.[handler] as (...values: unknown[]) => unknown)(...values);

/** A document with a body, as `[document, body]`. */
function page(): [Node, Node] {
  const body = new Node('body');
  return [new Node('#document').append(new Node('html').append(body)), body];
}

/** What `event.composedPath()` gives for a key pressed on a node. */
const pressedOn = (node: Node): unknown[] => [...ancestors(node), { window: true }];

describe('finding the <midi-player>', () => {
  it('takes the nearest player around the element', () => {
    const [, body] = page();
    const inner = new Node('midi-player');
    const transport = new Node('midi-transport');
    body.append(new Node('midi-player').append(new Node('div').append(inner.append(new Node('div').append(transport)))));
    expect(findPlayerElement(transport)).toBe(inner);
  });

  it('finds the player around a component that renders the element in its shadow root', () => {
    const [, body] = page();
    const player = new Node('midi-player');
    const controls = new Node('x-controls');
    const transport = new Node('midi-transport');
    body.append(player.append(new Node('section').append(controls)));
    controls.attachShadow().append(new Node('div').append(transport));
    expect(transport.closest('midi-player')).toBeNull(); // which is all the element used to try
    expect(findPlayerElement(transport)).toBe(player);
  });

  it('goes out through every shadow root on the way', () => {
    const [, body] = page();
    const player = new Node('midi-player');
    const outer = new Node('x-outer');
    const inner = new Node('x-inner');
    const pads = new Node('midi-pads');
    body.append(player.append(outer));
    outer.attachShadow().append(inner);
    inner.attachShadow().append(pads);
    expect(findPlayerElement(pads)).toBe(player);
  });

  it('resolves a selector in the shadow root the element is in before the document', () => {
    const [, body] = page();
    const app = new Node('x-app');
    const inApp = new Node('midi-player', 'p');
    const inPage = new Node('midi-player', 'p');
    const transport = new Node('midi-transport');
    body.append(inPage, app);
    app.attachShadow().append(inApp, transport);
    expect(findPlayerElement(transport, '#p')).toBe(inApp);
    // From the page itself, the same selector means the player in the page.
    const outside = new Node('midi-transport');
    body.append(outside);
    expect(findPlayerElement(outside, '#p')).toBe(inPage);
  });

  it('still finds what a selector points at in the document from inside a shadow root', () => {
    const [, body] = page();
    const player = new Node('midi-player', 'p');
    const app = new Node('x-app');
    const gate = new Node('midi-gate');
    body.append(player, app);
    app.attachShadow().append(gate);
    expect(findPlayerElement(gate, '#p')).toBe(player);
    expect(queryAround(gate, '#p')).toBe(player);
  });

  it('follows the selector when there is one, also inside another player', () => {
    const [, body] = page();
    const around = new Node('midi-player');
    const other = new Node('midi-player', 'other');
    const transport = new Node('midi-transport');
    body.append(around.append(transport), other);
    expect(findPlayerElement(transport, '#other')).toBe(other);
    expect(findPlayerElement(transport)).toBe(around);
  });

  it('finds nothing where there is nothing', () => {
    const [, body] = page();
    const transport = new Node('midi-transport');
    body.append(transport);
    expect(findPlayerElement(transport)).toBeNull();
    expect(findPlayerElement(transport, '#nope')).toBeNull();
  });
});

describe('staying on the <midi-player>', () => {
  /** A stand-in `<midi-player>`: its player is whatever object it was given. */
  const playerNode = (id: string, player: object): Node => Object.assign(new Node('midi-player', id), { getPlayer: async () => player });
  const follow = (host: Node, selector?: string) => {
    const seen: string[] = [];
    const stop = followPlayer(
      host as unknown as HTMLElement,
      selector,
      (player, element) => seen.push(`found ${(player as unknown as { name: string }).name} in ${(element as unknown as Node).localName}`),
      (error) => seen.push(`lost: ${error.message.split(':')[0]}`),
    );
    return { seen, stop };
  };
  const defined = (): void => void vi.stubGlobal('customElements', { whenDefined: async () => {} });

  it('hands over the player once it is there', async () => {
    defined();
    const [, body] = page();
    const transport = new Node('midi-transport');
    body.append(playerNode('p', { name: 'one' }), transport);
    const { seen } = follow(transport, '#p');
    expect(seen).toEqual([]);
    await settle();
    expect(seen).toEqual(['found one in midi-player']);
  });

  it('moves on to the player that replaced the one it followed', async () => {
    defined();
    const [, body] = page();
    const transport = new Node('midi-transport');
    const first = playerNode('p', { name: 'one' });
    body.append(first, transport);
    const { seen } = follow(transport, '#p');
    await settle();
    // A keyed re-render: the old element goes, a new one with the same id comes.
    first.remove();
    playersChanged();
    await settle();
    expect(seen).toEqual(['found one in midi-player', 'lost: <midi-transport> needs a <midi-player>']);
    body.append(playerNode('p', { name: 'two' }));
    playersChanged();
    await settle();
    expect(seen[2]).toBe('found two in midi-player');
  });

  it('picks up a player that is added after the element', async () => {
    defined();
    vi.useFakeTimers();
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const [, body] = page();
    const transport = new Node('midi-transport');
    body.append(transport);
    const { seen } = follow(transport, '#p');
    expect(seen).toEqual(['lost: <midi-transport> needs a <midi-player>']);
    // Still none a moment later: that is worth a line in the console, once.
    vi.runAllTimers();
    expect(report).toHaveBeenCalledTimes(1);
    body.append(playerNode('p', { name: 'late' }));
    playersChanged();
    await settle();
    expect(seen[1]).toBe('found late in midi-player');
  });

  it('says nothing in the console about a player that arrives in the same turn, or one that was taken away', async () => {
    defined();
    vi.useFakeTimers();
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const [, body] = page();
    const transport = new Node('midi-transport');
    body.append(transport);
    const { seen } = follow(transport, '#p');
    const player = playerNode('p', { name: 'one' });
    body.append(player);
    playersChanged();
    vi.runAllTimers();
    await settle();
    player.remove();
    playersChanged();
    vi.runAllTimers();
    const lost = 'lost: <midi-transport> needs a <midi-player>';
    expect(seen).toEqual([lost, 'found one in midi-player', lost]);
    expect(report).not.toHaveBeenCalled();
  });

  it('is not disturbed by players that come and go elsewhere', async () => {
    defined();
    const [, body] = page();
    const transport = new Node('midi-transport');
    body.append(playerNode('p', { name: 'one' }).append(transport));
    const { seen } = follow(transport);
    await settle();
    body.append(playerNode('q', { name: 'two' }));
    playersChanged();
    await settle();
    expect(seen).toEqual(['found one in midi-player']);
  });

  it('forgets a lookup that was overtaken, and everything once it is stopped', async () => {
    defined();
    const [, body] = page();
    const transport = new Node('midi-transport');
    const first = playerNode('p', { name: 'one' });
    body.append(first, transport);
    const { seen, stop } = follow(transport, '#p');
    // Replaced before the first player had been handed over.
    first.remove();
    body.append(playerNode('p', { name: 'two' }));
    playersChanged();
    await settle();
    expect(seen).toEqual(['found two in midi-player']);
    stop();
    body.querySelector('#p')?.remove();
    playersChanged();
    await settle();
    expect(seen).toEqual(['found two in midi-player']);
  });
});

/** As much of an element as `usesSpace` looks at. `is` lists what it counts as: "textarea", "[contenteditable]"... */
const element = (is: string[], editable = false) => ({
  isContentEditable: editable,
  matches: (selector: string) => selector.split(', ').some((part) => is.includes(part)),
});

describe('the Space shortcut of <midi-transport>', () => {
  const outside = [element(['body']), {}, {}]; // body, document, window

  it('acts on a key pressed on the page itself', () => {
    expect(usesSpace([element(['div']), ...outside])).toBe(false);
  });

  const own = ['textarea', 'input:not([type="range"])', 'select', 'button', 'summary', 'a[href]', '[role="checkbox"]', 'dialog[open]'];
  it.each(own)('leaves a key pressed on %s alone', (kind) => {
    expect(usesSpace([element([kind]), ...outside])).toBe(true);
  });

  it('acts on a key pressed on a slider, where focus is left after a seek', () => {
    // A real matcher for the two selectors that could match a slider.
    const slider = (attributes: Record<string, string>, tag = 'input') => ({
      isContentEditable: false,
      matches: (selector: string) =>
        selector.split(', ').some((part) => {
          if (part === 'input:not([type="range"])') return tag === 'input' && attributes.type !== 'range';
          if (part === 'input') return tag === 'input';
          const role = /^\[role="(.+)"\]$/.exec(part);
          return role ? attributes.role === role[1] : part === tag;
        }),
    });
    // The seek bar of <midi-transport>, in its shadow root, and the strip's slider.
    expect(usesSpace([slider({ type: 'range' }), {}, element(['midi-transport']), ...outside])).toBe(false);
    expect(usesSpace([slider({ role: 'slider' }, 'div'), {}, element(['midi-part-strip']), ...outside])).toBe(false);
    // Other inputs keep the key: text is typed into them, a checkbox is ticked with it.
    expect(usesSpace([slider({ type: 'text' }), ...outside])).toBe(true);
    expect(usesSpace([slider({ type: 'checkbox' }), ...outside])).toBe(true);
    expect(usesSpace([slider({}), ...outside])).toBe(true);
  });

  it('leaves a key pressed in editable text alone, also deep inside it', () => {
    expect(usesSpace([element(['[contenteditable]:not([contenteditable="false"])']), ...outside])).toBe(true);
    // A <span> inside a contenteditable <div>: the browser says so on the span itself.
    expect(usesSpace([element(['span'], true), ...outside])).toBe(true);
    // A text node inside a <textarea> in a shadow root: found further up the path.
    expect(usesSpace([{}, element(['span']), element(['textarea']), {}, ...outside])).toBe(true);
  });

  it('lets one listener act on a key press, however many transports and players hear it', () => {
    const event = { defaultPrevented: false };
    expect(claimKey(event)).toBe(true);
    // Also when the first one found that the key was for nobody, and left the event as it was.
    expect(claimKey(event)).toBe(false);
    event.defaultPrevented = true; // or when it kept the page from scrolling
    expect(claimKey(event)).toBe(false);
    // The next press is a new event.
    expect(claimKey({ defaultPrevented: false })).toBe(true);
  });

  it('leaves a key that the page has already handled alone', () => {
    const event = { defaultPrevented: true };
    expect(claimKey(event)).toBe(false);
    expect(claimKey(event)).toBe(false);
  });

  /** Two players on a page, each with a transport inside it, and a paragraph next to the second. */
  function twoPlayers() {
    const [, body] = page();
    const players = [new Node('midi-player', 'a'), new Node('midi-player', 'b')];
    const transports = [new Node('midi-transport'), new Node('midi-transport')];
    const aside = new Node('p');
    const lane = new Node('div');
    body.append(players[0].append(transports[0]), new Node('section').append(players[1].append(lane, transports[1]), aside));
    const candidates = transports.map((transport, index) => ({
      name: players[index].id,
      chains: [ancestors(transport), ancestors(players[index])],
    }));
    return { body, players, transports, aside, lane, candidates };
  }

  it('is for the first transport on the page when the key is pressed on the page itself', () => {
    const { body, candidates } = twoPlayers();
    expect(nearestToFocus(candidates, pressedOn(body))?.name).toBe('a');
    // One press, one player: there is no second answer to ask for.
    expect(nearestToFocus(candidates.slice(1), pressedOn(body))?.name).toBe('b');
  });

  it('is for the player the key was pressed in', () => {
    const { lane, candidates } = twoPlayers();
    expect(nearestToFocus(candidates, pressedOn(lane))?.name).toBe('b');
  });

  it('is for the transport whose own seek bar has focus', () => {
    const { transports, candidates } = twoPlayers();
    const seek = new Node('input');
    transports[1].attachShadow().append(seek);
    expect(nearestToFocus(candidates, pressedOn(seek))?.name).toBe('b');
  });

  it('is for the nearest transport when the key was pressed next to a player', () => {
    const { aside, candidates } = twoPlayers();
    expect(nearestToFocus(candidates, pressedOn(aside))?.name).toBe('b');
  });

  it('counts being inside the player for a transport that sits elsewhere and points at it', () => {
    const [, body] = page();
    const first = new Node('midi-player', 'a');
    const second = new Node('midi-player', 'b');
    const lane = new Node('div');
    const bar = new Node('footer');
    const transports = [new Node('midi-transport'), new Node('midi-transport')];
    body.append(first, second.append(lane), bar.append(...transports));
    const candidates = [
      { name: 'a', chains: [ancestors(transports[0]), ancestors(first)] },
      { name: 'b', chains: [ancestors(transports[1]), ancestors(second)] },
    ];
    expect(nearestToFocus(candidates, pressedOn(lane))?.name).toBe('b');
    expect(nearestToFocus(candidates, pressedOn(body))?.name).toBe('a');
  });

  it('is for nobody when no transport takes the key', () => {
    const { body } = twoPlayers();
    expect(nearestToFocus([], pressedOn(body))).toBeNull();
  });
});

describe('Space on a page with <midi-transport> elements', () => {
  /** A `<midi-player>` with a part loaded, and a count of how often it was asked to play or pause. */
  async function loaded(id: string) {
    const { player } = builtIn();
    await player.load({ midi: beat });
    return { node: playerElement(id, player), player, toggle: vi.spyOn(player, 'toggle') };
  }

  // Every transport that is in a document hears the key, so none may be left over from one test to the next.
  const made: MidiTransport[] = [];
  afterEach(() => {
    for (const transport of made.splice(0)) transport.disconnectedCallback();
  });

  /** A transport as Stencil would hand it over, on a host that is displayed unless said otherwise. */
  function transportOn(host: Node, props: { player?: string; noShortcut?: boolean } = {}, displayed = true): MidiTransport {
    Object.assign(host, { getClientRects: () => (displayed ? [{}] : []) });
    const transport = Object.assign(new MidiTransport(), { host: host as unknown as HTMLElement }, props);
    made.push(transport);
    return transport;
  }

  /** A key press on a node, heard by every transport in turn, as each hears it from the window. */
  function press(on: Node, transports: MidiTransport[], patch: Partial<KeyboardEvent> = {}) {
    const event = {
      code: 'Space',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
      composedPath: () => pressedOn(on),
      ...patch,
    };
    for (const transport of transports) transport.onKey(event as unknown as KeyboardEvent);
    return event;
  }

  /**
   * Two players on a page, `a` before `b`, each with a transport and a lane inside it. The
   * transports are connected last first, so that the order they were made in is not the order
   * they come in on the page.
   */
  async function stage(props: [object?, object?] = [], displayed: [boolean?, boolean?] = []) {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const b = await loaded('b');
    const hosts = [new Node('midi-transport'), new Node('midi-transport')];
    const lanes = [new Node('div'), new Node('div')];
    body.append(a.node.append(lanes[0], hosts[0]), b.node.append(lanes[1], hosts[1]));
    const transports = hosts.map((host, index) => transportOn(host, props[index], displayed[index] ?? true));
    for (const transport of [...transports].reverse()) transport.connectedCallback();
    await settle();
    return { body, a, b, hosts, lanes, transports };
  }

  it('starts one player per press: the first on the page, whichever transport was made first', async () => {
    const { body, a, b, transports } = await stage();
    const event = press(body, transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([1, 0]);
    expect(a.player.getState().playing).toBe(true);
    // The key is used up: the page does not scroll as well.
    expect(event.defaultPrevented).toBe(true);
  });

  it('is for the player the key was pressed in', async () => {
    const { a, b, lanes, transports } = await stage();
    press(lanes[1], transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
  });

  it('is for the player the key was pressed in when its transport sits somewhere else', async () => {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const b = await loaded('b');
    const lane = new Node('div');
    const hosts = [new Node('midi-transport'), new Node('midi-transport')];
    body.append(a.node, b.node.append(lane), new Node('footer').append(...hosts));
    const transports = [transportOn(hosts[0], { player: '#a' }), transportOn(hosts[1], { player: '#b' })];
    for (const transport of transports) transport.connectedCallback();
    await settle();
    press(lane, transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
  });

  it('passes the key on from a transport with no-shortcut, and leaves it to the page when every transport has it', async () => {
    const { body, a, b, transports } = await stage([{ noShortcut: true }]);
    expect(press(body, transports).defaultPrevented).toBe(true);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
    transports[1].noShortcut = true;
    expect(press(body, transports).defaultPrevented).toBe(false);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
  });

  it('starts no other player when the key is pressed in a transport with no-shortcut, or in the player of one', async () => {
    const { body, a, b, hosts, lanes, transports } = await stage([{ noShortcut: true }]);
    // The seek bar of the transport that has the key switched off, where focus is left after a seek.
    const seek = new Node('input');
    hosts[0].attachShadow().append(seek);
    for (const where of [seek, hosts[0], lanes[0]]) expect(press(where, transports).defaultPrevented).toBe(false);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 0]);
    // The other player still answers a key pressed in it, and one pressed on the page.
    press(lanes[1], transports);
    press(body, transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 2]);
  });

  it('starts no other player when the key is pressed in a transport with no-shortcut that sits outside its player', async () => {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const b = await loaded('b');
    const hosts = [new Node('midi-transport'), new Node('midi-transport')];
    body.append(a.node, b.node, new Node('footer').append(...hosts));
    const transports = [transportOn(hosts[0], { player: '#a', noShortcut: true }), transportOn(hosts[1], { player: '#b' })];
    for (const transport of transports) transport.connectedCallback();
    await settle();
    expect(press(hosts[0], transports).defaultPrevented).toBe(false);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 0]);
    // Pressed on the transport next to it, the key is that one's.
    press(hosts[1], transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
  });

  it('gives a player its key when it sits, with its transport, inside a player that has no-shortcut', async () => {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const b = await loaded('b');
    const [text, lane, seek] = [new Node('p'), new Node('div'), new Node('input')];
    const hosts = [new Node('midi-transport'), new Node('midi-transport')];
    hosts[1].attachShadow().append(seek);
    body.append(a.node.append(hosts[0], lane, new Node('section').append(b.node.append(text, hosts[1]))));
    const transports = [transportOn(hosts[0], { noShortcut: true }), transportOn(hosts[1])];
    for (const transport of transports) transport.connectedCallback();
    await settle();
    // In the inner player, on its transport and on that transport's seek bar: the inner player's.
    for (const where of [text, hosts[1], seek]) expect(press(where, transports).defaultPrevented).toBe(true);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 3]);
    // In the outer player but outside the inner one, the key stays switched off.
    for (const where of [lane, hosts[0]]) expect(press(where, transports).defaultPrevented).toBe(false);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 3]);
  });

  it('still answers through a second transport of the same player when the first has no-shortcut', async () => {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const b = await loaded('b');
    const lane = new Node('div');
    const hosts = [new Node('midi-transport'), new Node('midi-transport'), new Node('midi-transport')];
    body.append(b.node.append(hosts[2]), a.node.append(lane, hosts[0], hosts[1]));
    const transports = [transportOn(hosts[0], { noShortcut: true }), transportOn(hosts[1]), transportOn(hosts[2])];
    for (const transport of transports) transport.connectedCallback();
    await settle();
    expect(press(lane, transports).defaultPrevented).toBe(true);
    expect(press(hosts[0], transports).defaultPrevented).toBe(true);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([2, 0]);
  });

  it('passes over a transport that is not displayed', async () => {
    const { body, a, b, transports } = await stage([], [false, true]);
    press(body, transports);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 1]);
  });

  it.each(['shiftKey', 'ctrlKey', 'altKey', 'metaKey'] as const)('leaves Space with %s to the browser', async (modifier) => {
    const { body, a, b, transports } = await stage();
    // Shift+Space scrolls the page back up, and must go on doing that.
    const event = press(body, transports, { [modifier]: true });
    expect(event.defaultPrevented).toBe(false);
    expect([a.toggle.mock.calls.length, b.toggle.mock.calls.length]).toEqual([0, 0]);
  });

  it('keeps a key that is held down from scrolling the page, without toggling again', async () => {
    const { body, a, transports } = await stage();
    press(body, transports);
    const repeat = press(body, transports, { repeat: true });
    expect(repeat.defaultPrevented).toBe(true);
    expect(a.toggle).toHaveBeenCalledTimes(1);
  });

  it('lets go of a player that was taken away: nothing of it is shown, and neither the key nor the button reaches it', async () => {
    elementsDefined();
    browserTree();
    const [, body] = page();
    const a = await loaded('a');
    const host = new Node('midi-transport');
    body.append(a.node, host);
    const transport = transportOn(host, { player: '#a' });
    transport.connectedCallback();
    await settle();
    const button = (): Drawn => parts(transport.render(), 'button')[0];
    // The part is a second and a half long, which the clock rounds down.
    expect(drawn(transport.render()).join('')).toContain('0:00 / 0:01');
    expect(button().props?.disabled).toBe(false);
    // The stand-in is removed without being emptied, so what is checked here is the transport's own letting go.
    a.node.remove();
    playersChanged();
    const text = drawn(transport.render()).join('');
    expect(text).toContain('No player');
    expect(text).toContain('0:00 / 0:00');
    expect(button().props?.disabled).toBe(true);
    fire(button(), 'onClick');
    expect(press(body, [transport]).defaultPrevented).toBe(false);
    expect(a.toggle).not.toHaveBeenCalled();
    // And the element that left the page is not held on to.
    expect((transport as unknown as { element?: unknown }).element).toBeUndefined();
  });
});

describe('<midi-transport> without a player', () => {
  const mount = (body: Node, selector?: string) => {
    const host = new Node('midi-transport');
    body.append(host);
    const transport = new MidiTransport();
    Object.assign(transport, { host, player: selector });
    return transport;
  };

  it('says that there is no player, and why, instead of that it is loading', () => {
    vi.useFakeTimers();
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const [, body] = page();
    for (const transport of [mount(body), mount(body, '#nope')]) {
      // Before it has looked, there is nothing to say yet but that it is on its way.
      expect(drawn(transport.render())).toContain('Loading\u2026');
      transport.connectedCallback();
      const text = drawn(transport.render());
      expect(text).toContain('No player');
      expect(text).not.toContain('Loading\u2026');
      expect(transport.missing).toContain('needs a <midi-player>');
      transport.disconnectedCallback();
    }
    report.mockRestore();
  });

  it('shows the player once there is one', async () => {
    vi.stubGlobal('customElements', { whenDefined: async () => {} });
    const { player } = builtIn();
    await player.load({ midi: beat });
    const [, body] = page();
    const transport = mount(body, '#p');
    transport.connectedCallback();
    expect(drawn(transport.render())).toContain('No player');
    body.append(Object.assign(new Node('midi-player', 'p'), { getPlayer: async () => player }));
    playersChanged();
    await settle();
    const text = drawn(transport.render());
    expect(text).not.toContain('No player');
    expect(text).toContain('Play');
    transport.disconnectedCallback();
  });
});

describe('readouts', () => {
  it('writes bar and beat as 12.3, and nothing when no tempo is known', () => {
    expect(barBeat(12, 3)).toBe('12.3');
    expect(barBeat(0, 0)).toBe('');
  });

  it('describes a position for a screen reader', () => {
    expect(positionText(65000, 265000)).toBe('1:05 of 4:25');
    expect(positionText(300000, 265000)).toBe('4:25 of 4:25');
  });

  it('steps a seek bar by a second, or by a tenth in a short loop', () => {
    expect(seekStep(265000)).toBe(1000);
    expect(seekStep(2000)).toBe(100);
    expect(seekStep(0)).toBe(1000);
  });

  it('counts down in whole seconds, reaching 0:00 on arrival', () => {
    expect(countdown(16001)).toBe('0:17');
    expect(countdown(1)).toBe('0:01');
    expect(countdown(0)).toBe('0:00');
    expect(countdown(-50)).toBe('0:00');
  });
});

describe('readPads', () => {
  it('reads a pad list', () => {
    const { pads, error } = readPads('Kick:36, Snare:snare');
    expect(error).toBeNull();
    expect(pads.map((pad) => [pad.name, pad.note])).toEqual([
      ['Kick', 36],
      ['Snare', 38],
    ]);
  });

  it('gives no pads for an empty list', () => {
    expect(readPads('')).toEqual({ pads: [], error: null });
    expect(readPads(null)).toEqual({ pads: [], error: null });
  });

  it('hands back the reason instead of throwing on a note that does not exist', () => {
    const { pads, error } = readPads('Kick:36, Oops:notanote');
    expect(pads).toEqual([]);
    expect(error?.message).toContain('notanote');
  });
});

describe('what <midi-gate> shows', () => {
  const state = { status: 'ready', error: null, playing: false, blocked: false } as const;
  const view = (patch: object = {}, started = false, dismissed = false) => gateView({ state: { ...state, ...patch }, started, dismissed });

  it('stays closed until the player is found, and with nothing loaded', () => {
    expect(gateView({ state: null, started: false, dismissed: false })).toBe('closed');
    expect(view({ status: 'idle' })).toBe('closed');
  });

  it('shows that the track is loading', () => {
    expect(view({ status: 'loading' })).toBe('loading');
  });

  it('asks for a click before the first play', () => {
    expect(view()).toBe('start');
  });

  it('is closed while the music plays, and stays closed when it is paused', () => {
    expect(view({ playing: true }, true)).toBe('closed');
    expect(view({}, true)).toBe('closed');
    // Loading something else, such as a new tempo, does not bring it back either.
    expect(view({ status: 'loading' }, true)).toBe('closed');
  });

  it('comes back when the browser blocks playback', () => {
    expect(view({ blocked: true }, true)).toBe('start');
    expect(view({ blocked: true, status: 'loading' })).toBe('start');
  });

  it('shows an error whatever else is going on', () => {
    const error = new Error('404');
    expect(view({ status: 'error', error })).toBe('error');
    expect(view({ status: 'error', error, playing: true }, true)).toBe('error');
  });

  it('stays closed once the visitor has closed it', () => {
    expect(view({}, false, true)).toBe('closed');
    expect(view({ status: 'error', error: new Error('404') }, false, true)).toBe('closed');
  });
});

describe('<midi-gate> and the player it points at', () => {
  it('follows the player that takes the place of the first, and closes when there is none', async () => {
    vi.stubGlobal('customElements', { whenDefined: async () => {} });
    const first = builtIn().player;
    await first.load({ midi: beat });
    const second = builtIn().player;
    const [, body] = page();
    const host = new Node('midi-gate');
    const element = (player: object): Node => Object.assign(new Node('midi-player', 'p'), { getPlayer: async () => player });
    body.append(host, element(first));
    const gate = new MidiGate();
    Object.assign(gate, { host, player: '#p' });
    const view = (): unknown => (gate.render() as { children: Array<{ props: Record<string, unknown> }> }).children[0].props['data-view'];
    gate.connectedCallback();
    await settle();
    expect(view()).toBe('start');
    // Replaced by a player that is still fetching its track.
    body.querySelector('#p')?.remove();
    body.append(element(second));
    const loading = second.load({ midi: new Promise<never>(() => {}) });
    playersChanged();
    await settle();
    expect(view()).toBe('loading');
    void loading;
    // Taken away, with nothing in its place.
    body.querySelector('#p')?.remove();
    playersChanged();
    expect(view()).toBe('closed');
    gate.disconnectedCallback();
  });

  it('gives keyboard focus to what return-focus finds next to it in a shadow root, not to its namesake in the page', async () => {
    elementsDefined();
    const { player } = builtIn();
    await player.load({ midi: beat });
    const [root, body] = page();
    const got: string[] = [];
    const target = (where: string): Node => Object.assign(new Node('button', 'here'), { focus: () => got.push(where) });
    const app = new Node('x-app');
    const host = Object.assign(new Node('midi-gate'), { isConnected: true });
    body.append(playerElement('p', player), target('the page'), app);
    app.attachShadow().append(host, target('the app'));
    // Focus is nowhere, as on a page that has just loaded.
    vi.stubGlobal('document', {
      activeElement: null,
      body,
      documentElement: body.parentNode,
      querySelector: (selector: string) => root.querySelector(selector),
    });
    const dialog = {
      open: false,
      showModal(): void {
        this.open = true;
      },
      close(): void {
        this.open = false;
      },
      contains: () => false,
    };
    const gate = new MidiGate();
    Object.assign(gate, { host, player: '#p', returnFocus: '#here', dialog });
    gate.connectedCallback();
    await settle();
    const shown = gate.render();
    gate.componentDidRender();
    expect(dialog.open).toBe(true);
    // The visitor presses the start button, the music plays, and the gate closes.
    fire(parts(shown, 'button')[0], 'onClick');
    await settle();
    expect(player.getState().playing).toBe(true);
    gate.render();
    gate.componentDidRender();
    expect(dialog.open).toBe(false);
    expect(got).toEqual(['the app']);
    gate.disconnectedCallback();
  });
});

describe('<midi-pads> and the player it points at', () => {
  it('ends the notes it holds down when its player is taken away', async () => {
    elementsDefined();
    const { player } = builtIn();
    const trigger = vi.spyOn(player, 'trigger');
    const [, body] = page();
    const element = playerElement('p', player);
    const host = Object.assign(new Node('midi-pads'), { hasAttribute: () => false });
    body.append(element, host);
    const pads = new MidiPads();
    Object.assign(pads, { host, player: '#p', notes: 'Kick:36, Snare:38' });
    pads.connectedCallback();
    await settle();
    const kick = (): Drawn => parts(pads.render(), 'button')[0];
    fire(kick(), 'onPointerDown', { button: 0, pointerId: 1, currentTarget: { setPointerCapture: () => {} } });
    expect(trigger).toHaveBeenLastCalledWith({ type: 'noteOn', note: 36 });
    expect(kick().props?.['aria-pressed']).toBe('true');
    // The pointer is still down when the player goes.
    element.remove();
    playersChanged();
    expect(trigger).toHaveBeenLastCalledWith({ type: 'noteOff', note: 36 });
    expect(trigger).toHaveBeenCalledTimes(2);
    expect(kick().props?.['aria-pressed']).toBe('false');
    pads.disconnectedCallback();
  });
});

describe('<midi-part-strip>', () => {
  // 120 bpm in 4/4: a bar is two seconds.
  const tempo = createTempoMap(null, 120);

  it('has no bar lines without a tempo, a length or a width', () => {
    expect(barLines(null, 10000, 500)).toEqual([]);
    expect(barLines(tempo, 0, 500)).toEqual([]);
    expect(barLines(tempo, 10000, 0)).toEqual([]);
  });

  it('draws a line where each bar after the first starts', () => {
    expect(barLines(tempo, 8000, 800)).toEqual([2000, 4000, 6000]);
    expect(barLines(tempo, 9000, 800)).toEqual([2000, 4000, 6000, 8000]);
  });

  it('thins the lines out so that they stay apart', () => {
    // 100 bars in 240 pixels: room for 20 lines, so every 8th bar.
    const lines = barLines(tempo, 200000, 240, 12);
    expect(lines.slice(0, 3)).toEqual([16000, 32000, 48000]);
    expect(lines.length).toBeLessThanOrEqual(20);
    const gap = (index: number): number => ((lines[index] - lines[index - 1]) / 200000) * 240;
    for (let index = 1; index < lines.length; index++) expect(gap(index)).toBeGreaterThanOrEqual(12);
  });

  it('moves by a bar with the arrow keys', () => {
    expect(seekByKey('ArrowRight', 2500, 20000, tempo)).toBe(4000);
    expect(seekByKey('ArrowUp', 4000, 20000, tempo)).toBe(6000);
    expect(seekByKey('ArrowLeft', 4500, 20000, tempo)).toBe(2000);
    expect(seekByKey('ArrowDown', 500, 20000, tempo)).toBe(0);
  });

  it('moves by five seconds when no tempo is known', () => {
    expect(seekByKey('ArrowRight', 2500, 20000, null)).toBe(7500);
    expect(seekByKey('ArrowLeft', 2500, 20000, null)).toBe(0);
  });

  it('moves by a tenth with the page keys, and to the ends with Home and End', () => {
    expect(seekByKey('PageUp', 5000, 20000, tempo)).toBe(7000);
    expect(seekByKey('PageDown', 5000, 20000, tempo)).toBe(3000);
    expect(seekByKey('Home', 5000, 20000, tempo)).toBe(0);
    expect(seekByKey('End', 5000, 20000, tempo)).toBe(20000);
  });

  it('never leaves the piece, and ignores other keys and a piece without length', () => {
    expect(seekByKey('ArrowRight', 19500, 20000, tempo)).toBe(20000);
    expect(seekByKey('PageUp', 19500, 20000, null)).toBe(20000);
    expect(seekByKey('a', 5000, 20000, tempo)).toBeNull();
    expect(seekByKey('ArrowRight', 0, 0, tempo)).toBeNull();
  });
});

describe('<midi-piano-roll>', () => {
  it('lists the beats up to a time, with the bar number on each first beat', () => {
    const tempo = createTempoMap(null, 120);
    if (!tempo) throw new Error('no tempo');
    const grid = beatGrid(tempo, 4000);
    expect([...grid.times]).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000]);
    expect(grid.labels).toEqual(['1', '', '', '', '2', '', '', '', '3']);
    expect(beatGrid(tempo, 1e9, 10).times.length).toBe(10);
  });

  it('finds the first beat at or after a time', () => {
    const times = Float64Array.of(0, 500, 1000, 1500);
    expect(firstBeatFrom(times, -200)).toBe(0);
    expect(firstBeatFrom(times, 500)).toBe(1);
    expect(firstBeatFrom(times, 501)).toBe(2);
    expect(firstBeatFrom(times, 5000)).toBe(4);
  });

  it('finds the next note through the player, however far away it is', async () => {
    const { player } = await manual([
      { time: 100, note: 'kick', duration: 50 },
      { time: 500000, note: 'snare', duration: 50 },
    ]);
    expect(nextNote(player, 0, 500050)?.time).toBe(100);
    expect(nextNote(player, 100, 500050)?.time).toBe(100);
    expect(nextNote(player, 101, 500050)?.time).toBe(500000);
    expect(nextNote(player, 500001, 500050)).toBeNull();
  });

  it('keeps its hint out of the way of what <midi-gate> shows in the same place', () => {
    const state = { error: null, blocked: false, playing: true };
    expect(showsHint(state, 5000)).toBe(true);
    // Paused somewhere in the piece: nothing covers the roll.
    expect(showsHint({ ...state, playing: false }, 5000)).toBe(true);
    // Not started yet: the gate's start button is there.
    expect(showsHint({ ...state, playing: false }, 0)).toBe(false);
    // The browser wants a click, or the track could not be loaded.
    expect(showsHint({ ...state, playing: false, blocked: true }, 5000)).toBe(false);
    expect(showsHint({ ...state, error: new Error('404') }, 5000)).toBe(false);
  });

  it('tells a MIDI file from one that is not before anything is loaded', () => {
    expect(unreadableMidi(smf(0, 480, [[[0, 0x90, 60, 100], [480, 0x80, 60, 0], [0, ...END]]]).buffer as ArrayBuffer)).toBeNull();
    const text = new TextEncoder().encode('this is a text file, not MIDI\n').buffer as ArrayBuffer;
    expect(unreadableMidi(text)?.message).toContain('MThd');
    expect(unreadableMidi(new ArrayBuffer(0))).toBeInstanceOf(Error);
  });

  it('moves keyboard focus to something that stays before "Skip to it" takes its own button away', async () => {
    const { player } = builtIn();
    await player.load({ midi: [{ time: 20000, note: 'kick', duration: 50 }] });
    const focused: string[] = [];
    const button = {};
    const transport = { getClientRects: () => [{}], setFocus: async () => void focused.push('transport') };
    const mount = (withTransport: boolean, active: unknown) => {
      const roll = new MidiPianoRoll();
      Object.assign(roll, {
        host: { shadowRoot: { activeElement: active } },
        midi: player,
        element: { querySelector: () => (withTransport ? transport : null) },
        fileInput: { focus: () => focused.push('file input') },
        hintTime: 20000,
      });
      return roll as unknown as { skipAhead(button: unknown): void };
    };
    mount(true, button).skipAhead(button);
    expect(player.time).toBe(19000);
    expect(focused).toEqual(['transport']);
    // Without a transport to go to, the roll's own first control.
    mount(false, button).skipAhead(button);
    expect(focused).toEqual(['transport', 'file input']);
    // A button that did not have focus (a click in a browser that gives it none) moves nothing.
    mount(true, null).skipAhead(button);
    expect(focused).toEqual(['transport', 'file input']);
  });

  it('asks for a stretch at a time instead of the whole piece', () => {
    const asked: Array<[number, number]> = [];
    const player = {
      eventsBetween: (from: number, to: number) => {
        asked.push([from, to]);
        return [];
      },
    };
    expect(nextNote(player, 1000, 100000)).toBeNull();
    expect(asked).toEqual([
      [1000, 31000],
      [31000, 91000],
      [91000, 211000],
    ]);
  });

  /** A canvas that takes every drawing and shows none of it. */
  const blankCanvas = () => {
    const context = new Proxy({}, { get: () => () => {}, set: () => true });
    return { clientWidth: 800, clientHeight: 240, width: 0, height: 0, getContext: () => context };
  };

  /** A roll as it is once Stencil has loaded it, next to its player on a page and pointing at it. */
  function mountRoll(body: Node, selector: string) {
    elementsDefined();
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    const host = Object.assign(new Node('midi-piano-roll'), { isConnected: true });
    body.append(host);
    const roll = new MidiPianoRoll();
    Object.assign(roll, { host, player: selector, canvas: blankCanvas() });
    roll.componentDidLoad();
    return roll;
  }

  const farNote = [{ time: 20000, note: 'kick', duration: 50 }];

  it('shows its hint from the moment the music starts, before the clock has moved', async () => {
    const { player } = builtIn();
    await player.load({ midi: farNote });
    const [, body] = page();
    body.append(playerElement('p', player));
    const roll = mountRoll(body, '#p');
    await settle();
    player.update();
    // Stopped at the start: the middle of the roll is left to the start button.
    expect(roll.hint).toBe('');
    await player.play();
    // The same instant, so there is no new position to draw: only that it plays now.
    player.update();
    expect(roll.hint).toBe('First note in 0:20');
    roll.disconnectedCallback();
  });

  it('takes its hint away when the browser refuses to play or the audio fails, though the clock stands still', async () => {
    for (const trouble of ['refused', 'failed'] as const) {
      const { player, element, at } = await withMedia(farNote);
      const [, body] = page();
      body.append(playerElement('p', player));
      const roll = mountRoll(body, '#p');
      await settle();
      // Paused five seconds in.
      at(5000);
      expect(roll.hint).toBe('First note in 0:15');
      if (trouble === 'refused') {
        element.play = () => Promise.reject(Object.assign(new Error('not without a click'), { name: 'NotAllowedError' }));
        expect(await player.play()).toBe(false);
        expect(player.getState().blocked).toBe(true);
      } else {
        element.fail('the audio is gone');
        expect(player.getState().error).not.toBeNull();
      }
      player.update();
      expect(roll.hint).toBe('');
      roll.disconnectedCallback();
    }
  });

  const part = smf(0, 480, [[[0, 0x90, 60, 100], [480, 0x80, 60, 0], [0, ...END]]]);

  /** A file as the roll reads it. Its bytes arrive when `arrive()` is called. */
  function slowFile(name: string) {
    let arrive = (): void => {};
    const read = new Promise<ArrayBuffer>((resolve) => (arrive = () => resolve(part.slice().buffer as ArrayBuffer)));
    return { file: { name, type: 'audio/midi', arrayBuffer: () => read }, arrive };
  }

  /** A roll on a player, and a second player that takes the place of the first when `replace()` is called. */
  async function replaceable() {
    const first = builtIn().player;
    await first.load({ midi: beat });
    const second = builtIn().player;
    await second.load({ midi: beat });
    const [, body] = page();
    const element = playerElement('p', first);
    body.append(element);
    const roll = mountRoll(body, '#p');
    await settle();
    const calls = (player: MidiPlayer) => ({
      pause: vi.spyOn(player, 'pause'),
      load: vi.spyOn(player, 'load'),
      seek: vi.spyOn(player, 'seek'),
      play: vi.spyOn(player, 'play'),
    });
    const replace = async (): Promise<void> => {
      // What <midi-player> does when it leaves the page: says so, then empties its player.
      element.remove();
      playersChanged();
      first.dispose();
      body.append(playerElement('p', second));
      playersChanged();
      await settle();
    };
    const open = (file: object): Promise<void> => (roll as unknown as { open(files: object[]): Promise<void> }).open([file]);
    return { roll, first: calls(first), second: calls(second), firstPlayer: first, secondPlayer: second, replace, open };
  }

  it('opens a file in the player and calls the part by the name of the file for as long as it is loaded', async () => {
    const { roll, first, firstPlayer, open } = await replaceable();
    const { file, arrive } = slowFile('mine.mid');
    const opened = open(file);
    arrive();
    await opened;
    expect(first.load).toHaveBeenCalledTimes(1);
    expect(first.play).toHaveBeenCalledTimes(1);
    expect(roll.info).toBe('mine.mid, format 0, 1 track, 1 note, 120 bpm');
    // The page loads its own part again, as a new `midi` or `bpm` attribute does: that is not the file.
    await firstPlayer.load({ midi: beat });
    expect(roll.info).toBe('MIDI part, 1 track, 4 notes');
    roll.disconnectedCallback();
  });

  it('drops a file whose player was replaced while the file was being read', async () => {
    const { roll, first, second, replace, open } = await replaceable();
    const { file, arrive } = slowFile('mine.mid');
    const opened = open(file);
    await replace();
    arrive();
    await opened;
    // Neither the player that left, which is empty for good, nor the one that came, which has its own part.
    for (const player of [first, second]) {
      expect(player.pause).not.toHaveBeenCalled();
      expect(player.load).not.toHaveBeenCalled();
    }
    expect(roll.info).toMatch(/^MIDI part, .*4 notes/);
    roll.disconnectedCallback();
  });

  it('leaves the player that came in alone when the one a file was loading into was replaced', async () => {
    const { roll, first, second, secondPlayer, replace, open } = await replaceable();
    let loadedIt = (): void => {};
    first.load.mockImplementation(() => new Promise((resolve) => (loadedIt = () => resolve(secondPlayer))));
    const { file, arrive } = slowFile('mine.mid');
    const opened = open(file);
    arrive();
    await settle();
    expect(first.load).toHaveBeenCalledTimes(1);
    await replace();
    loadedIt();
    await opened;
    expect(first.seek).not.toHaveBeenCalled();
    expect(first.play).not.toHaveBeenCalled();
    expect(second.load).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    // What the roll shows now is the part of the player that came in, under the roll's own name for it.
    expect(roll.info).toMatch(/^MIDI part, .*4 notes/);
    roll.disconnectedCallback();
  });
});

describe('<midi-player>', () => {
  const props = { midi: 'drums.mid', audio: 'song.mp3', bpm: 174, autoplay: true };
  const plan = (changed: Reloaded[], first = false, patch: object = {}) => reloadPlan(new Set(changed), first, { ...props, ...patch });

  it('loads only what changed', () => {
    expect(plan(['midi', 'audio'], true).sources).toEqual({ midi: 'drums.mid', bpm: 174, audio: 'song.mp3' });
    expect(plan(['audio']).sources).toEqual({ audio: 'song.mp3' });
    // A tempo is applied by loading the MIDI again, and leaves the audio alone.
    expect(plan(['bpm']).sources).toEqual({ midi: 'drums.mid', bpm: 174 });
    // A removed attribute unloads what it named.
    const removed = { midi: undefined, audio: null, bpm: null };
    expect(plan(['midi', 'audio'], false, removed).sources).toEqual({ midi: null, bpm: null, audio: null });
  });

  it('autoplays a first load and a new track, not a new tempo', () => {
    expect(plan(['midi', 'audio'], true).play).toBe(true);
    expect(plan(['bpm'], true).play).toBe(true);
    expect(plan(['midi']).play).toBe(true);
    expect(plan(['audio']).play).toBe(true);
    expect(plan(['bpm']).play).toBe(false);
    expect(plan(['bpm', 'audio']).play).toBe(true);
    expect(plan(['midi', 'audio'], true, { autoplay: false }).play).toBe(false);
  });

  it('types getPlayer() as the player, not as the element', () => {
    // In the generated types the element's interface is called MidiPlayer too. Checked by `npm run typecheck`.
    expectTypeOf<Awaited<ReturnType<Components.MidiPlayer['getPlayer']>>>().toEqualTypeOf<MidiPlayer>();
    expectTypeOf<Awaited<ReturnType<HTMLMidiPlayerElement['getPlayer']>>>().toEqualTypeOf<MidiPlayer>();
  });

  const bytes = smf(0, 480, [[[0, 0x90, 36, 100], [480, 0x80, 36, 0], [0, ...END]]]);

  /** An element as Stencil would hand it over, and a `fetch` whose answers the test lets through by hand. */
  function mount(attributes: Partial<Pick<MidiPlayerComponent, 'midi' | 'bpm' | 'offset' | 'loop' | 'autoplay'>>) {
    const pending: Array<{ url: string; answer: () => void }> = [];
    vi.stubGlobal(
      'fetch',
      (url: string) => new Promise<Response>((resolve) => pending.push({ url, answer: () => resolve(new Response(bytes.slice())) })),
    );
    const element = new MidiPlayerComponent();
    const emitter = { emit: () => {} };
    Object.assign(element, { host: {}, midiState: emitter, midiNote: emitter, midiBeat: emitter }, attributes);
    /** Lets the oldest request that is still waiting have its file. */
    const answer = async (): Promise<void> => {
      pending.shift()?.answer();
      await settle();
    };
    return { element, pending, answer };
  }

  it('starts by itself with autoplay, once the track is there', async () => {
    const { element, answer } = mount({ midi: 'drums.mid', autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    expect(player.getState()).toMatchObject({ status: 'loading', playing: false });
    await answer();
    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true, playing: true });
    element.disconnectedCallback();
  });

  it('starts nothing when it was removed while its track was still loading', async () => {
    const { element, answer } = mount({ midi: 'drums.mid', autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    element.disconnectedCallback();
    await answer();
    // Playing here would be a clock running on a player with nothing loaded, with no end.
    expect(player.getState()).toMatchObject({ status: 'idle', hasMidi: false, playing: false });
  });

  it('waits for the new load when it was removed and put back while the first was on its way', async () => {
    const { element, pending, answer } = mount({ midi: 'drums.mid', autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    element.disconnectedCallback();
    element.connectedCallback();
    await settle();
    expect(pending.length).toBe(2);
    await answer(); // the load that was overtaken
    expect(player.getState()).toMatchObject({ status: 'loading', playing: false });
    await answer();
    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true, playing: true });
    element.disconnectedCallback();
  });

  it('leaves a paused player paused when only the tempo changes, and starts a new track', async () => {
    const { element, answer } = mount({ midi: 'drums.mid', bpm: 174, autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    await answer();
    player.pause();
    setProp(element, 'bpm', 120);
    await settle();
    await answer();
    expect(player.timeline?.bpm).toBe(120);
    expect(player.getState().playing).toBe(false);
    setProp(element, 'midi', 'other.mid');
    await settle();
    await answer();
    expect(player.getState().playing).toBe(true);
    element.disconnectedCallback();
  });

  it('keeps playing through a change of tempo', async () => {
    const { element, answer } = mount({ midi: 'drums.mid', bpm: 174, autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    await answer();
    setProp(element, 'bpm', 120);
    await settle();
    await answer();
    expect(player.getState()).toMatchObject({ status: 'ready', playing: true });
    element.disconnectedCallback();
  });

  it('still starts the new track when its load is overtaken by a change of tempo', async () => {
    const { element, pending, answer } = mount({ midi: 'drums.mid', autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    setProp(element, 'bpm', 120);
    await settle();
    expect(pending.length).toBe(2);
    await answer();
    await answer();
    expect(player.getState()).toMatchObject({ status: 'ready', playing: true });
    element.disconnectedCallback();
  });

  it('does not put back what a script set on the player when the other attribute changes', async () => {
    const { element } = mount({ offset: -48 });
    const player = await element.getPlayer();
    element.connectedCallback();
    expect([player.offset, player.loop]).toEqual([-48, false]);
    player.offset = 30;
    setProp(element, 'loop', true);
    expect([player.offset, player.loop]).toEqual([30, true]);
    player.loop = false;
    setProp(element, 'offset', -20);
    expect([player.offset, player.loop]).toEqual([-20, false]);
    element.disconnectedCallback();
  });

  it('leaves its store saying that nothing plays when it is taken out of the document', async () => {
    const { element, answer } = mount({ midi: 'drums.mid', autoplay: true });
    const player = await element.getPlayer();
    element.connectedCallback();
    await settle();
    await answer();
    // What a transport outside the element shows.
    const store = playerStore(player);
    expect(store.state).toMatchObject({ status: 'ready', playing: true });
    element.disconnectedCallback();
    expect(store.state).toMatchObject({ status: 'idle', playing: false, hasMidi: false });
  });

  it('tells the elements that follow a player when it comes and when it goes', async () => {
    vi.stubGlobal('customElements', { whenDefined: async () => {} });
    const { element } = mount({});
    const player = await element.getPlayer();
    const [, body] = page();
    const transport = new Node('midi-transport');
    const host = Object.assign(new Node('midi-player', 'p'), { getPlayer: async () => player });
    body.append(transport);
    const seen: string[] = [];
    const stop = followPlayer(
      transport as unknown as HTMLElement,
      '#p',
      (found) => seen.push(found === player ? 'found' : 'another'),
      () => seen.push('lost'),
    );
    body.append(host);
    element.connectedCallback();
    await settle();
    host.remove();
    element.disconnectedCallback();
    await settle();
    expect(seen).toEqual(['lost', 'found', 'lost']);
    stop();
  });
});
