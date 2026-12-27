import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MidiPlayer } from './core/player.js';
import { useMidiPlayer } from './react.js';

// The players being driven from a frame loop: which hooks drive each one, in the order they
// took over, and whether the player ran its own loop before the first of them did.
const driven = new WeakMap<MidiPlayer, { users: object[]; autoUpdate: boolean }>();

/** Takes over a player's updates. Returns the function that hands them back the way they were. */
function takeOver(player: MidiPlayer, user: object): () => void {
  let entry = driven.get(player);
  if (!entry) {
    entry = { users: [], autoUpdate: player.autoUpdate };
    driven.set(player, entry);
  }
  const current = entry;
  current.users.push(user);
  player.setAutoUpdate(false);
  return () => {
    const index = current.users.indexOf(user);
    if (index >= 0) current.users.splice(index, 1);
    if (current.users.length > 0) return; // another <MidiFrameSync /> still drives this player
    driven.delete(player);
    // A player made with `autoUpdate: false` belongs to a loop of its owner's: starting the
    // built-in one here would update it twice a frame.
    player.setAutoUpdate(current.autoUpdate);
  };
}

/**
 * Advances the player from react-three-fiber's frame loop instead of its own
 * requestAnimationFrame, so MIDI callbacks run right before the frame they affect is rendered.
 * This is also what keeps events flowing in XR sessions, and with `frameloop="never"` when you
 * call `advance()` yourself.
 *
 * With `frameloop="demand"` there are only the frames somebody asks for, so there the player
 * stays on its own loop and this hook does nothing: call `invalidate()` from the callbacks that
 * change the picture. An XR session is the exception, because its frames come whatever the
 * setting: the hook takes over for as long as the session lasts.
 *
 * The default priority of -1 runs before ordinary `useFrame` callbacks and leaves
 * react-three-fiber's automatic rendering on.
 *
 * On unmount, and while React keeps the component hidden because something in the canvas is
 * suspended, the player has the `autoUpdate` setting it had before: its own loop runs only if it
 * was running then. Used more than once for the same player, only the first one mounted advances
 * it, so the player still gets one update per frame.
 */
export function useMidiFrameSync(player?: MidiPlayer, priority = -1): void {
  const resolved = useMidiPlayer(player);
  const user = useRef<object>(null);
  if (user.current === null) user.current = {};
  const self = user.current;

  const frameloop = useThree((state) => state.frameloop);
  const xr = useThree((state) => state.gl.xr);
  const [presenting, setPresenting] = useState(false);
  useEffect(() => {
    // Not every renderer has an XR manager.
    if (!xr?.addEventListener) return;
    const follow = (): void => setPresenting(xr.isPresenting === true);
    follow();
    xr.addEventListener('sessionstart', follow);
    xr.addEventListener('sessionend', follow);
    return () => {
      xr.removeEventListener('sessionstart', follow);
      xr.removeEventListener('sessionend', follow);
    };
  }, [xr]);

  const drives = frameloop !== 'demand' || presenting;
  // A layout effect, because that is where `useFrame` subscribes: React takes both away when it
  // hides a suspended canvas and brings both back, so the player is never left waiting for
  // frames from a hook that gets none.
  useLayoutEffect(() => (drives ? takeOver(resolved, self) : undefined), [resolved, self, drives]);
  useFrame(() => {
    if (driven.get(resolved)?.users[0] === self) resolved.update();
  }, priority);
}

/** Component form of `useMidiFrameSync`: drop `<MidiFrameSync />` anywhere inside `<Canvas>`. */
export function MidiFrameSync({ player, priority }: { player?: MidiPlayer; priority?: number }): null {
  useMidiFrameSync(player, priority);
  return null;
}
