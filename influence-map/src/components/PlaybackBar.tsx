// The player under the map (▶ Play): mode, play/pause, the clock, a scrubber, speed and a caption.
// The clock itself lives in App (usePlaybackClock); this only shows it and sends the reader's input.

import { captionAt, clockLabel, formatUsd, givingAt, type PlayMode, type Schedule } from '../lib/playback';

const MODES: { id: PlayMode; label: string; hint: string }[] = [
  { id: 'history', label: 'History', hint: 'People and ties appear in the year each tie began' },
  { id: 'grow', label: 'Grow', hint: "One person's own ties, appearing in the year each began" },
  { id: 'money', label: 'Money', hint: 'Money ties appear by year, with documented giving adding up' },
];

const SPEEDS = [0.5, 1, 2, 4];

interface Props {
  schedule: Schedule;
  t: number;
  playing: boolean;
  speed: number;
  originName: string | null;
  onMode: (m: PlayMode) => void;
  onPlay: () => void;
  onSeek: (t: number) => void;
  onSpeed: (s: number) => void;
  onClose: () => void;
}

export default function PlaybackBar({ schedule, t, playing, speed, originName, onMode, onPlay, onSeek, onSpeed, onClose }: Props) {
  const caption = captionAt(schedule, t);
  const money = schedule.mode === 'money' ? givingAt(schedule, t) : null;
  const atEnd = t >= schedule.end;
  return (
    <div className="player" role="region" aria-label="Playback">
      <div className="player-row">
        <span className="player-modes" role="group" aria-label="What to play">
          {MODES.map((m) => (
            <button key={m.id} className={schedule.mode === m.id ? 'on' : ''} title={m.hint} onClick={() => onMode(m.id)}>
              {m.label}
            </button>
          ))}
        </span>
        {schedule.mode === 'grow' && originName && <span className="player-origin">{originName}'s ties</span>}
        <button className="player-x" onClick={onClose} aria-label="Stop playback">
          ×
        </button>
      </div>
      <div className="player-row">
        <button className="player-play" onClick={onPlay} aria-label={playing ? 'Pause' : atEnd ? 'Replay' : 'Play'}>
          {playing ? '❚❚' : atEnd ? '↺' : '▶'}
        </button>
        <span className="player-clock">{clockLabel(schedule, t)}</span>
        <input
          className="player-scrub"
          type="range"
          min={schedule.start}
          max={schedule.end}
          step={0.01}
          value={Math.min(t, schedule.end)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Year"
        />
        <button
          className="player-speed"
          onClick={() => onSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
          aria-label={`Speed ${speed}×`}
        >
          {speed}×
        </button>
      </div>
      <div className="player-caption">
        {money != null && money > 0 && (
          <span className="player-money" title="Giving recorded in the files (reported totals or FEC filings), cycles up to this year">
            {formatUsd(money)} given
          </span>
        )}
        {caption || 'Earliest documented tie in each case, not when people met'}
        {atEnd && schedule.mode !== 'grow' && schedule.undated > 0 && (
          <span className="player-note">
            {' '}
            · {schedule.undated} undated {schedule.undated === 1 ? 'tie' : 'ties'} placed with their people
          </span>
        )}
      </div>
    </div>
  );
}

/** The ▶ Play button on the map, shown when nothing is playing. */
export function PlayButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="play-fab" onClick={onClick} aria-label="Play the map's history">
      ▶ <span>Play</span>
    </button>
  );
}
