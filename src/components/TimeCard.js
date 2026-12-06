import React, { useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  BiBookOpen, BiCalendarCheck, BiHeadphone,
} from 'react-icons/bi';
import { GOALS, setSetting } from '../redux/settings/settingsSlice';
import { dayKey, useReadingTime } from '../lib/readingTime';

const MINUTE = 60 * 1000;
const WEEK = 7;
const RING = 2 * Math.PI * 34;

// "under 1 min", "12 min", "1 h 5 min"
export const formatTime = (ms) => {
  if (!ms) return '0 min';
  if (ms < MINUTE) return 'under 1 min';
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
};

// The number in the ring and its unit: "<1" min, "24" min, "1:05" hours.
const ringTime = (ms) => {
  if (ms > 0 && ms < MINUTE) return ['<1', 'min'];
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return [String(minutes), 'min'];
  return [`${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`, 'hours'];
};

const ZERO = {
  r: 0, l: 0, t: 0, a: 0, p: 0,
};

// The last seven days, oldest first.
const lastDays = () => Array.from({ length: WEEK }, (_, index) => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - (WEEK - 1 - index));
  return date;
});

// Days in a row with at least a minute, up to today (a day not yet
// started does not break the streak).
const streakOf = (days) => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  const has = (key) => days[key] && days[key].t >= MINUTE;
  if (!has(dayKey(date))) date.setDate(date.getDate() - 1);
  let count = 0;
  while (has(dayKey(date)) && count < 5000) {
    count += 1;
    date.setDate(date.getDate() - 1);
  }
  return count;
};

// Reading and listening time on the home page: today (or the day chosen in
// the chart), the last seven days, the streak and the daily goal.
function TimeCard() {
  const dispatch = useDispatch();
  const goal = useSelector((store) => store.settings.dailyGoal) || 0;
  const { days } = useReadingTime();
  const [chosen, setChosen] = useState(null);
  const [goalOpen, setGoalOpen] = useState(false);

  const week = useMemo(() => lastDays().map((date) => {
    const key = dayKey(date);
    return {
      key,
      date,
      label: date.toLocaleDateString('en', { weekday: 'short' }),
      long: date.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' }),
      day: days[key] || ZERO,
    };
  }), [days]);
  const streak = useMemo(() => streakOf(days), [days]);

  const todayKey = week[WEEK - 1].key;
  const shown = week.find((item) => item.key === chosen) || week[WEEK - 1];
  const isToday = shown.key === todayKey;
  const { day } = shown;
  const weekTotal = week.reduce((sum, item) => sum + item.day.t, 0);
  const goalMs = goal * MINUTE;
  const scaleTop = Math.max(goalMs, ...week.map((item) => item.day.t), 10 * MINUTE);
  const progress = goalMs ? Math.min(1, day.t / goalMs) : 0;
  const reached = goalMs > 0 && day.t >= goalMs;
  const anything = Object.keys(days).length > 0;

  return (
    <section className={`time-card${anything ? '' : ' time-card-empty'}`} aria-label="Your time">
      <div className="time-head">
        <h2>Your time</h2>
        {streak > 0 && (
          <span className="time-streak">
            <BiCalendarCheck aria-hidden="true" />
            {streak === 1 ? '1 day' : `${streak} days in a row`}
          </span>
        )}
      </div>

      {!anything ? (
        <p className="time-empty">
          Your reading and listening time will show here (only while you are
          on the page).
        </p>
      ) : (
        <>
          <div className="time-main">
            <div className={`time-ring${goalMs ? '' : ' no-goal'}${reached ? ' reached' : ''}`}>
              {goalMs > 0 && (
                <svg viewBox="0 0 80 80" aria-hidden="true">
                  <circle className="time-ring-track" cx="40" cy="40" r="34" />
                  <circle
                    className="time-ring-fill"
                    cx="40"
                    cy="40"
                    r="34"
                    strokeDasharray={RING}
                    strokeDashoffset={RING * (1 - progress)}
                  />
                </svg>
              )}
              <div className="time-ring-text" aria-hidden="true">
                <strong>{ringTime(day.t)[0]}</strong>
                <small>{ringTime(day.t)[1]}</small>
              </div>
            </div>
            <div className="time-detail">
              <p className="time-when">
                {isToday ? 'Today' : shown.long}
                {goalMs > 0 && (
                  <span>{reached ? ' · goal reached' : ` · goal ${goal} min`}</span>
                )}
              </p>
              <p className="time-total">{formatTime(day.t)}</p>
              <ul className="time-split">
                <li>
                  <BiBookOpen aria-hidden="true" />
                  <span>{`Reading ${formatTime(day.r)}`}</span>
                </li>
                <li>
                  <BiHeadphone aria-hidden="true" />
                  <span>{`Listening ${formatTime(day.l)}`}</span>
                </li>
              </ul>
              {(day.p > 0 || day.a > 0) && (
                <p className="time-counts">
                  {[
                    day.p > 0 && `${day.p} ${day.p === 1 ? 'page' : 'pages'} read`,
                    day.a > 0 && `${day.a} ${day.a === 1 ? 'ayah' : 'ayahs'} listened to`,
                  ].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          </div>

          <div className="time-week" role="group" aria-label="The last seven days">
            {goalMs > 0 && (
              <span
                className="time-goal-line"
                style={{ bottom: `calc(22px + ${(goalMs / scaleTop) * 64}px)` }}
                aria-hidden="true"
              />
            )}
            {week.map((item) => {
              const height = item.day.t ? Math.max(4, (item.day.t / scaleTop) * 64) : 0;
              const selected = item.key === shown.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`time-bar${selected ? ' selected' : ''}`}
                  aria-pressed={selected}
                  aria-label={`${item.long}: ${formatTime(item.day.t)}`}
                  title={`${item.long}: ${formatTime(item.day.t)}`}
                  onClick={() => setChosen(item.key === todayKey ? null : item.key)}
                >
                  <span className="time-bar-track">
                    <span className="time-bar-fill" style={{ height: `${height}px` }} />
                  </span>
                  <span className="time-bar-label">{item.key === todayKey ? 'Today' : item.label}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="time-foot">
        {anything && <span>{`Last 7 days: ${formatTime(weekTotal)}`}</span>}
        <button
          type="button"
          className="link-button"
          aria-expanded={goalOpen}
          onClick={() => setGoalOpen(!goalOpen)}
        >
          {goal ? `Daily goal: ${goal} min` : 'Set a daily goal'}
        </button>
      </div>
      {goalOpen && (
        <div className="time-goals" role="group" aria-label="Daily goal">
          {GOALS.map((minutes) => (
            <button
              key={minutes}
              type="button"
              className={`chip${goal === minutes ? ' active' : ''}`}
              aria-pressed={goal === minutes}
              onClick={() => {
                dispatch(setSetting('dailyGoal', minutes));
                setGoalOpen(false);
              }}
            >
              {minutes ? `${minutes} min` : 'No goal'}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export default TimeCard;
