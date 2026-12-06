import React from 'react';
import PropTypes from 'prop-types';
import { REPEATS, SPEEDS } from '../redux/settings/settingsSlice';

// How many times a range of ayahs is played; 0: until stopped.
export const LAPS = [3, 5, 10, 0];

const lapLabel = (times) => (times ? `${times}×` : '∞');

// Options for memorising, under the audio controls: play each ayah several
// times, play a range of ayahs again and again, and slow down or speed up.
function MemoriseOptions({
  total, ayah, whole, repeat, speed, loop, onRepeat, onSpeed, onLoop,
}) {
  const ayahs = Array.from({ length: total }, (_, index) => index + 1);
  const setRange = (from, to) => onLoop({
    ...loop, from: Math.min(from, to), to: Math.max(from, to), lap: 0,
  });

  return (
    <div className="memorise" role="group" aria-label="Memorising options">
      <div className="memo-row">
        <span className="memo-label">{whole ? 'Repeat the surah' : 'Repeat each ayah'}</span>
        <div className="memo-chips">
          {REPEATS.map((times) => (
            <button
              key={times}
              type="button"
              className={`memo-chip${repeat === times ? ' on' : ''}`}
              aria-pressed={repeat === times}
              onClick={() => onRepeat(times)}
            >
              {`${times}×`}
            </button>
          ))}
        </div>
      </div>

      {!whole && (
        <div className="memo-row">
          <span className="memo-label">Loop ayahs</span>
          <div className="memo-chips">
            <button
              type="button"
              className={`memo-chip${loop ? '' : ' on'}`}
              aria-pressed={!loop}
              onClick={() => onLoop(null)}
            >
              Off
            </button>
            {LAPS.map((times) => {
              const on = Boolean(loop) && loop.times === times;
              return (
                <button
                  key={times}
                  type="button"
                  className={`memo-chip${on ? ' on' : ''}`}
                  aria-pressed={on}
                  aria-label={times ? `Play the range ${times} times` : 'Play the range until stopped'}
                  onClick={() => onLoop(loop
                    ? { ...loop, times, lap: 0 }
                    : {
                      from: ayah, to: Math.min(total, ayah + 2), times, lap: 0,
                    })}
                >
                  {lapLabel(times)}
                </button>
              );
            })}
          </div>
          {loop && (
            <div className="memo-range">
              <label htmlFor="loop-from">
                From ayah
                <select
                  id="loop-from"
                  value={loop.from}
                  onChange={(event) => setRange(Number(event.target.value), loop.to)}
                >
                  {ayahs.map((number) => <option key={number} value={number}>{number}</option>)}
                </select>
              </label>
              <label htmlFor="loop-to">
                to
                <select
                  id="loop-to"
                  value={loop.to}
                  onChange={(event) => setRange(loop.from, Number(event.target.value))}
                >
                  {ayahs.map((number) => <option key={number} value={number}>{number}</option>)}
                </select>
              </label>
            </div>
          )}
        </div>
      )}

      <div className="memo-row">
        <span className="memo-label">Speed</span>
        <div className="memo-chips">
          {SPEEDS.map((value) => (
            <button
              key={value}
              type="button"
              className={`memo-chip${speed === value ? ' on' : ''}`}
              aria-pressed={speed === value}
              onClick={() => onSpeed(value)}
            >
              {`${value}×`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

MemoriseOptions.propTypes = {
  total: PropTypes.number.isRequired,
  ayah: PropTypes.number.isRequired,
  whole: PropTypes.bool.isRequired,
  repeat: PropTypes.number.isRequired,
  speed: PropTypes.number.isRequired,
  loop: PropTypes.shape({
    from: PropTypes.number,
    to: PropTypes.number,
    times: PropTypes.number,
    lap: PropTypes.number,
  }),
  onRepeat: PropTypes.func.isRequired,
  onSpeed: PropTypes.func.isRequired,
  onLoop: PropTypes.func.isRequired,
};

MemoriseOptions.defaultProps = { loop: null };

export default MemoriseOptions;
