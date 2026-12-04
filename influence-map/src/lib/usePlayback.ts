// The playback clock: runs on animation frames while playing. The map reads `time` every frame
// (a ref, so nothing re-renders 60 times a second); the player gets `shown`, about 10 times a second.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PACE, type Schedule } from './playback';

export function usePlaybackClock(schedule: Schedule | null) {
  const time = useRef(0);
  const [shown, setShown] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  // A new schedule starts from the beginning and plays.
  useEffect(() => {
    if (!schedule) {
      setPlaying(false);
      return;
    }
    time.current = schedule.start;
    setShown(schedule.start);
    setPlaying(true);
  }, [schedule]);

  useEffect(() => {
    if (!playing || !schedule) return;
    let last = performance.now();
    let frame = 0;
    let lastShown = -1;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      time.current = Math.min(schedule.end, time.current + (dt / PACE[schedule.mode]) * speed);
      const step = Math.floor(time.current * 10);
      if (step !== lastShown) {
        lastShown = step;
        setShown(time.current);
      }
      if (time.current >= schedule.end) {
        setShown(schedule.end);
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, schedule, speed]);

  const seek = useCallback((t: number) => {
    time.current = t;
    setShown(t);
  }, []);

  const toggle = useCallback(() => {
    if (!schedule) return;
    if (!playing && time.current >= schedule.end) {
      time.current = schedule.start;
      setShown(schedule.start);
    }
    setPlaying((p) => !p);
  }, [playing, schedule]);

  return { time, shown, playing, speed, setSpeed, seek, toggle };
}
