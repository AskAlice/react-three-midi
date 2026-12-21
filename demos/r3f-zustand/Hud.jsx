import { useProgress } from '@react-three/drei';
import { useEffect, useState } from 'react';
import { DRUMS, formatTime } from '../shared/song';
import { player, useMidi, useScene } from './store';

function Pad({ note, name }) {
  // Selecting a boolean means a pad re-renders only when its own note starts or stops.
  const lit = useMidi((state) => state.activeNotes.includes(note));
  const count = useScene((state) => state.hits[note]);
  return (
    <button
      type="button"
      className={lit ? 'pad lit' : 'pad'}
      aria-label={`${name}, played ${count} times. Press to play it yourself.`}
      onPointerDown={() => player.trigger({ type: 'noteOn', note })}
      onPointerUp={() => player.trigger({ type: 'noteOff', note })}
      onPointerLeave={() => player.isNoteOn(note) && player.trigger({ type: 'noteOff', note })}
    >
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
  const playing = useMidi((state) => state.playing);
  const time = useMidi((state) => state.time);
  const duration = useMidi((state) => state.duration);
  const toggle = useMidi((state) => state.toggle);
  const seek = useMidi((state) => state.seek);
  return (
    <div className="transport">
      <button type="button" className="key" aria-pressed={playing} onClick={toggle}>
        {playing ? 'Pause' : 'Play'}
      </button>
      <span className="clock">
        {formatTime(time)} / {formatTime(duration)}
      </span>
      <input
        className="seek"
        type="range"
        aria-label="Position in the track"
        min={0}
        max={Math.max(1, Math.round(duration))}
        step={100}
        value={Math.min(time, duration)}
        onChange={(event) => seek(Number(event.target.value))}
      />
    </div>
  );
}

function Curtain() {
  const playing = useMidi((state) => state.playing);
  const error = useMidi((state) => state.error);
  const play = useMidi((state) => state.play);
  const { active, progress } = useProgress();
  const [started, setStarted] = useState(false);

  // Try to start right away, as the page always did. Browsers that insist on a click first
  // leave the button below on screen.
  useEffect(() => {
    play();
  }, [play]);
  useEffect(() => {
    if (playing) setStarted(true);
  }, [playing]);

  if (error) {
    return (
      <div className="curtain" role="alert">
        <p>The track could not be loaded. {error.message}</p>
      </div>
    );
  }
  if (started) return null;
  return (
    <div className="curtain">
      <button type="button" className="start" autoFocus onClick={play}>
        Start the music
      </button>
      <p>{active ? `Loading the scene, ${Math.round(progress)}%` : 'Browsers only play sound after a click.'}</p>
    </div>
  );
}

export default function Hud() {
  const toggle = useMidi((state) => state.toggle);

  useEffect(() => {
    const onKey = (event) => {
      if (event.code !== 'Space' || event.target.closest('button, input')) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  return (
    <>
      <a className="back" href={import.meta.env.BASE_URL}>
        All demos
      </a>
      <div className="strip">
        <Transport />
        <div className="pads">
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
      <Curtain />
    </>
  );
}
