import { useFrame } from '@react-three/fiber';
import { useEffect } from 'react';
import type { MidiPlayer } from './core/player.js';
import { useMidiPlayer } from './react.js';

/**
 * Advances the player from react-three-fiber's frame loop instead of its own
 * requestAnimationFrame, so MIDI callbacks run right before the frame they affect is rendered.
 * This is also what keeps events flowing in XR sessions and with a custom `frameloop`.
 *
 * The default priority of -1 runs before ordinary `useFrame` callbacks and leaves
 * react-three-fiber's automatic rendering on.
 */
export function useMidiFrameSync(player?: MidiPlayer, priority = -1): void {
  const resolved = useMidiPlayer(player);
  useEffect(() => {
    resolved.setAutoUpdate(false);
    return () => resolved.setAutoUpdate(true);
  }, [resolved]);
  useFrame(() => resolved.update(), priority);
}

/** Component form of `useMidiFrameSync`: drop `<MidiFrameSync />` anywhere inside `<Canvas>`. */
export function MidiFrameSync({ player, priority }: { player?: MidiPlayer; priority?: number }): null {
  useMidiFrameSync(player, priority);
  return null;
}
