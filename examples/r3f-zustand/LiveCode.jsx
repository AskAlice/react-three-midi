import { useEffect, useRef } from 'react';
import { useMidiPlayer } from 'react-three-midi/react';
import { attachLiveCode } from '../shared/livecode';
import { NIGHT_PANEL } from './reactions';
import { liveStage, useStage } from './stage';
import { useScene } from './store';

/**
 * The code panel. What the notes, the beat and the spectrum do to the scene is the code in
 * reactions.js and nothing else: the panel runs it against the objects on the stage, and runs it
 * again after every edit, while the music plays on.
 *
 * It renders nothing itself. The panel is plain DOM that it adds once the models are on the
 * stage and removes when it unmounts; under StrictMode that happens twice in a row, which is
 * fine, because each panel takes everything its code subscribed to with it.
 */
export default function LiveCode() {
  const player = useMidiPlayer();
  const ready = useStage((state) => state.ready);
  const version = useStage((state) => state.version);
  const live = useRef(null); // the panel, and the version of the stage its code was started on

  useEffect(() => {
    if (!ready) return undefined;
    const panel = attachLiveCode(player, liveStage, NIGHT_PANEL);
    live.current = { panel, version: useStage.getState().version };
    // The camera frames the walker next to the open panel.
    useScene.setState({ panel: panel.element });
    return () => {
      live.current = null;
      useScene.setState({ panel: null });
      panel.dispose();
    };
  }, [player, ready]);

  // A part was swapped while the code was running (a component was mounted again, as on a hot
  // reload): the code still holds the old object, so it is started again on the new one.
  useEffect(() => {
    if (!live.current || live.current.version >= version) return;
    live.current.version = version;
    live.current.panel.run();
  }, [version]);

  return null;
}
