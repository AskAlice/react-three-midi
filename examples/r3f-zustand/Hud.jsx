import { useProgress } from '@react-three/drei';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  curtainState,
  DRUMS,
  drumPad,
  formatBar,
  formatTime,
  reloadSong,
  SEEK_STEP,
  seekText,
  spaceToggles,
  startMusic,
  toggleMusic,
} from '../shared/song';
import { player, useMidi, useScene } from './store';

function Pad({ note, name, color }) {
  // Selecting a boolean means a pad re-renders only when its own note starts or stops.
  const lit = useMidi((state) => state.activeNotes.includes(note));
  const count = useScene((state) => state.hits[note]);
  const button = useRef(null);

  // drumPad plays the note while the pad is held, by pointer or by key, and keeps aria-pressed.
  // In an effect, not a ref callback: it must not be taken off and put back while a note is held.
  useEffect(() => drumPad(button.current, player, note), [note]);

  return (
    <button ref={button} type="button" className={lit ? 'pad lit' : 'pad'} style={{ '--pad-color': color }} aria-label={`${name} pad`}>
      <span className="pad-name">{name}</span>
      <span className="pad-count">{count}</span>
    </button>
  );
}

function Switch({ name, children }) {
  const checked = useScene((state) => state[name]);
  const set = useScene((state) => state.set);
  return (
    <label>
      <input type="checkbox" checked={checked} onChange={(event) => set({ [name]: event.target.checked })} />
      {children}
    </label>
  );
}

function Transport() {
  // Each selector is one field of the store: the clock re-renders ten times a second, and
  // nothing else does.
  const playing = useMidi((state) => state.playing);
  const time = useMidi((state) => state.time);
  const duration = useMidi((state) => state.duration);
  const bar = useMidi((state) => state.bar);
  const beat = useMidi((state) => state.beat);
  const seek = useMidi((state) => state.seek);
  const slider = useRef(null);
  const position = Math.min(time, duration);

  // The slider keeps its own value and is told the time when the time changes. As a controlled
  // input (`value={position}`) it could not be moved with the keyboard: after every key press
  // React put it back on the time of the last render, which the browser rounds to a whole step,
  // and took that for a second change, so each arrow key sought forward and straight back.
  // A layout effect, which runs with the render: a plain effect may be held back until the next
  // key press and would then undo that press with the time from before it.
  useLayoutEffect(() => {
    slider.current.value = String(position);
  }, [position]);

  return (
    <div className="transport">
      <button type="button" className={playing ? 'key on' : 'key'} onClick={() => toggleMusic(player)}>
        {playing ? 'Pause' : 'Play'}
      </button>
      <span className="clock">
        {formatTime(time)} / {formatTime(duration)}
      </span>
      <span className={beat === 1 ? 'beat down' : 'beat'} title="Bar and beat">
        {formatBar(bar, beat)}
      </span>
      <input
        className="seek"
        type="range"
        aria-label="Position in the track"
        ref={slider}
        aria-valuetext={seekText(time, duration)}
        min={0}
        max={Math.max(1, Math.round(duration))}
        step={SEEK_STEP}
        defaultValue={0}
        onChange={(event) => seek(Number(event.target.value))}
      />
    </div>
  );
}

/** What lies over the scene until there is something to see and hear: all of it read from the two stores. */
function Curtain() {
  const playing = useMidi((state) => state.playing);
  const status = useMidi((state) => state.status);
  const blocked = useMidi((state) => state.blocked);
  const error = useMidi((state) => state.error);
  const failure = useScene((state) => state.failure);
  // The models: drei counts what three.js is loading.
  const { active, progress } = useProgress();
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(true);

  // Try to start right away. A browser that insists on a click first says so in the store
  // (`blocked`), and the button below comes up.
  useEffect(() => {
    let current = true;
    startMusic(player).then(() => current && setStarting(false));
    return () => {
      current = false;
    };
  }, []);
  useEffect(() => {
    if (playing) setStarted(true);
  }, [playing]);

  // A scene that cannot be drawn: the music that started by itself stops, once. It is the
  // visitor's to start again, with the strip, which stays in reach under the message.
  const halted = useRef(false);
  useEffect(() => {
    if (!failure || !playing || halted.current) return;
    halted.current = true;
    player.pause();
  }, [failure, playing]);

  const track = failure ? 'error' : curtainState({ playing, status, blocked, error }, { started, starting });
  // The music may be playing before the models are there.
  const state = track ?? (active ? 'loading' : null);

  if (state === 'error') {
    return (
      <div className="curtain" data-state="error" role="alert">
        <p className="curtain-title">{failure ? 'The scene could not be drawn' : 'The track could not be loaded'}</p>
        <p className="curtain-detail">{(failure ?? error).message}</p>
        {failure ? (
          // A model that did not arrive may arrive the next time.
          <button type="button" className="key" onClick={() => window.location.reload()}>
            Reload the page
          </button>
        ) : (
          <button type="button" className="key" onClick={() => reloadSong(player)}>
            Try again
          </button>
        )}
      </div>
    );
  }
  if (state === 'loading') {
    return (
      <div className="curtain" data-state="loading" role="status">
        <p>{track ? 'Loading the track' : `Loading the scene, ${Math.round(progress)}%`}</p>
      </div>
    );
  }
  if (!state) return null;
  return (
    <div className="curtain" data-state={state}>
      <button type="button" className="start" autoFocus onClick={() => startMusic(player)}>
        Start the music
      </button>
      {state === 'blocked' && <p>Your browser plays sound only after a click.</p>}
    </div>
  );
}

export default function Hud() {
  // Space plays and pauses, wherever the focus is, except on something that uses the key itself.
  useEffect(() => spaceToggles(player), []);

  // The open code panel ends where the strip begins, however many rows the strip takes.
  const strip = useRef(null);
  useEffect(() => {
    const root = document.documentElement;
    const clearance = new ResizeObserver(() => root.style.setProperty('--livecode-bottom', `${strip.current.offsetHeight}px`));
    clearance.observe(strip.current);
    return () => {
      clearance.disconnect();
      root.style.removeProperty('--livecode-bottom');
    };
  }, []);

  return (
    <>
      <a className="back" href="../../">
        All examples
      </a>
      <div ref={strip} className="strip">
        <Transport />
        {/* On a phone the tray is the strip's second row, and scrolls sideways. */}
        <div className="tray">
          <div className="pads" role="group" aria-label="Drum pads">
            {DRUMS.map((drum) => (
              <Pad key={drum.note} {...drum} />
            ))}
          </div>
          <div className="switches">
            <Switch name="cameraKeepsPace">Camera keeps pace</Switch>
            <Switch name="wireframe">Wireframe</Switch>
            <Switch name="weaver">Second walker</Switch>
            <Switch name="stats">Frame rate</Switch>
          </div>
        </div>
      </div>
      <Curtain />
    </>
  );
}
