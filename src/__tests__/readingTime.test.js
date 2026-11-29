import { act, renderHook } from '@testing-library/react';
import {
  IDLE, addAyahsListened, dayKey, setListening, setReadingPage, startReadingTime, useReadingTime,
} from '../lib/readingTime';
import { formatTime } from '../components/TimeCard';

const MINUTE = 60 * 1000;
const store = {
  getState: () => ({ auth: { ready: true, user: null } }),
  subscribe: () => () => {},
};

const todayOf = (result) => result.current.days[dayKey()] || {
  r: 0, l: 0, t: 0, a: 0, p: 0,
};

const wait = (ms) => act(() => {
  jest.advanceTimersByTime(ms);
});

describe('reading and listening time', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 10, 20, 10, 0, 0));
    window.localStorage.clear();
    startReadingTime(store);
  });

  afterAll(() => jest.useRealTimers());

  it('counts reading only while the reader is active', () => {
    const { result } = renderHook(() => useReadingTime());
    act(() => setReadingPage(3));
    wait(MINUTE);
    expect(todayOf(result).r).toBeGreaterThanOrEqual(MINUTE - 5000);
    // Ten minutes more without touching the page: the clock stops two
    // minutes after the last activity (opening the page).
    wait(10 * MINUTE);
    const afterIdle = todayOf(result).r;
    expect(afterIdle).toBeLessThanOrEqual(IDLE + 5000);
    expect(afterIdle).toBeGreaterThanOrEqual(IDLE - 5000);
    expect(todayOf(result).p).toBe(1);
    // Activity starts the clock again, without counting the pause.
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    wait(30 * 1000);
    expect(todayOf(result).r - afterIdle).toBeLessThanOrEqual(35 * 1000);
    act(() => setReadingPage(null));
    const closed = todayOf(result).r;
    wait(MINUTE);
    expect(todayOf(result).r).toBe(closed);
  });

  it('counts listening while the recitation sounds, once in the total', () => {
    const { result } = renderHook(() => useReadingTime());
    const before = todayOf(result);
    act(() => setListening(true));
    wait(5 * MINUTE);
    act(() => setListening(false));
    act(() => addAyahsListened(7));
    wait(MINUTE);
    const after = todayOf(result);
    expect(after.l - before.l).toBe(5 * MINUTE);
    expect(after.t - before.t).toBe(5 * MINUTE);
    expect(after.a - before.a).toBe(7);
  });

  it('formats durations', () => {
    expect(formatTime(0)).toBe('0 min');
    expect(formatTime(20 * 1000)).toBe('under 1 min');
    expect(formatTime(12 * MINUTE)).toBe('12 min');
    expect(formatTime(65 * MINUTE)).toBe('1 h 5 min');
    expect(formatTime(120 * MINUTE)).toBe('2 h');
  });
});
