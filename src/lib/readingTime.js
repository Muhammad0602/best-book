import { useSyncExternalStore } from 'react';
import supabase from './supabase';
import { newId } from './geometry';

/*
  Time spent with the Quran: reading and listening, day by day.

  Reading counts only while a surah is on screen and the reader is active:
  every scroll, tap, key or page turn is activity, and after IDLE without any
  the clock stops (the quiet time before that still counts, since reading a
  page takes a while). It never counts while the app is in the background.
  Listening counts only while the recitation is actually sounding, also with
  the screen off. Time spent doing both at once counts once in the total.

  Each account keeps its own copy on the device (like the marks). For
  signed-in readers every device sends its own day totals to the
  `reading_time` table (one row per device and day, protected by Row Level
  Security) and reads the other devices' rows, so the totals add up.
*/

export const IDLE = 2 * 60 * 1000;
const TICK = 5000;
const PAGE_READ = 15 * 1000; // active time on a page before it counts as read
const MAX_READ_STEP = 60 * 1000;
const MAX_LISTEN_STEP = 15 * 60 * 1000;
const KEY = 'bestbook.time.';
const GUEST = 'guest';
const TABLE = 'reading_time';
const PULL_DAYS = 400;

export const dayKey = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const emptyDay = () => ({
  r: 0, l: 0, t: 0, a: 0, p: [],
});

const read = (owner) => {
  try {
    const raw = window.localStorage.getItem(KEY + owner);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && parsed.days) {
      return {
        device: parsed.device || newId(),
        days: parsed.days,
        dirty: parsed.dirty || [],
        remote: parsed.remote || {},
      };
    }
  } catch (error) {
    // Unreadable: start again.
  }
  return {
    device: newId(), days: {}, dirty: [], remote: {},
  };
};

const remove = (owner) => {
  try {
    window.localStorage.removeItem(KEY + owner);
  } catch (error) {
    // nothing to do
  }
};

let owner = GUEST;
let data = null;
let snapshot = { days: {}, version: 0 };
const listeners = new Set();

let readingPage = null;
let lastActivity = 0;
let readFrom = 0;
let listening = false;
let listenFrom = 0;
const pageTime = new Map(); // `${day}:${page}` -> ms of active reading

let saveTimer = null;
let pushTimer = null;
let tableMissing = false;

const save = () => {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!data) return;
  try {
    window.localStorage.setItem(KEY + owner, JSON.stringify(data));
  } catch (error) {
    // Storage full or blocked: the time still shows until the app is closed.
  }
};

const saveSoon = () => {
  if (!saveTimer) saveTimer = setTimeout(save, 15000);
};

// What the screens show: this device plus the account's other devices.
const rebuild = () => {
  const days = {};
  const add = (key, day) => {
    const into = days[key] || {
      r: 0, l: 0, t: 0, a: 0, p: 0,
    };
    into.r += day.r || 0;
    into.l += day.l || 0;
    into.t += day.t || 0;
    into.a += day.a || 0;
    into.p += Array.isArray(day.p) ? day.p.length : day.p || 0;
    days[key] = into;
  };
  Object.entries(data.days).forEach(([key, day]) => add(key, day));
  Object.entries(data.remote).forEach(([key, day]) => add(key, day));
  snapshot = { days, version: snapshot.version + 1 };
  listeners.forEach((listener) => listener());
};

const today = () => {
  const key = dayKey();
  if (!data.days[key]) data.days[key] = emptyDay();
  if (!data.dirty.includes(key)) data.dirty.push(key);
  return data.days[key];
};

const isVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

// Sends this device's changed days to the account.
const push = async () => {
  clearTimeout(pushTimer);
  pushTimer = null;
  if (!supabase || owner === GUEST || tableMissing || !isOnline() || !data.dirty.length) return;
  const keys = [...data.dirty];
  const rows = keys.filter((key) => data.days[key]).map((key) => {
    const day = data.days[key];
    return {
      user_id: owner,
      device_id: data.device,
      day: key,
      reading_seconds: Math.round(day.r / 1000),
      listening_seconds: Math.round(day.l / 1000),
      total_seconds: Math.round(day.t / 1000),
      ayahs: day.a,
      pages: day.p.length,
      updated_at: new Date().toISOString(),
    };
  });
  const sentFor = owner;
  try {
    const { error } = await supabase.from(TABLE)
      .upsert(rows, { onConflict: 'user_id,device_id,day' });
    if (error) throw error;
    if (owner !== sentFor) return;
    const today0 = dayKey();
    // Today keeps changing, so it stays on the list.
    data.dirty = data.dirty.filter((key) => !keys.includes(key) || key === today0);
    save();
  } catch (error) {
    // The table has not been created yet: keep the time on the device only.
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) tableMissing = true;
  }
};

const pushSoon = (delay = 60000) => {
  if (owner === GUEST || pushTimer) return;
  pushTimer = setTimeout(push, delay);
};

// The account's other devices.
export const pullTime = async () => {
  if (!supabase || owner === GUEST || tableMissing || !isOnline()) return;
  const since = new Date();
  since.setDate(since.getDate() - PULL_DAYS);
  const pulledFor = owner;
  try {
    const { data: rows, error } = await supabase.from(TABLE)
      .select('device_id, day, reading_seconds, listening_seconds, total_seconds, ayahs, pages')
      .gte('day', dayKey(since))
      .neq('device_id', data.device)
      .limit(5000);
    if (error) throw error;
    if (owner !== pulledFor) return;
    const remote = {};
    rows.forEach((row) => {
      const into = remote[row.day] || {
        r: 0, l: 0, t: 0, a: 0, p: 0,
      };
      into.r += row.reading_seconds * 1000;
      into.l += row.listening_seconds * 1000;
      into.t += row.total_seconds * 1000;
      into.a += row.ayahs;
      into.p += row.pages;
      remote[row.day] = into;
    });
    data.remote = remote;
    save();
    rebuild();
  } catch (error) {
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) tableMissing = true;
  }
};

// Moves the time forward to now.
const tick = () => {
  if (!data) return;
  const now = Date.now();
  let read0 = 0;
  if (readingPage && isVisible()) {
    const until = Math.min(now, lastActivity + IDLE);
    read0 = Math.min(MAX_READ_STEP, Math.max(0, until - readFrom));
  }
  readFrom = now;
  let listen0 = 0;
  if (listening) {
    listen0 = Math.min(MAX_LISTEN_STEP, Math.max(0, now - listenFrom));
    listenFrom = now;
  }
  if (!read0 && !listen0) return;
  const day = today();
  day.r += read0;
  day.l += listen0;
  day.t += Math.max(read0, listen0);
  if (read0) {
    const key = `${dayKey()}:${readingPage}`;
    const spent = (pageTime.get(key) || 0) + read0;
    pageTime.set(key, spent);
    if (spent >= PAGE_READ && !day.p.includes(readingPage)) day.p.push(readingPage);
  }
  saveSoon();
  pushSoon();
  rebuild();
};

const onActivity = () => {
  if (!readingPage) return;
  const now = Date.now();
  // Coming back after a pause: the pause itself is not counted.
  if (now - lastActivity > IDLE) tick();
  lastActivity = now;
};

// The reading screen tells which mushaf page is in front of the reader
// (null when it closes).
export const setReadingPage = (page) => {
  if (!data) return;
  tick();
  if (page && !readingPage) {
    lastActivity = Date.now();
    readFrom = Date.now();
  }
  readingPage = page || null;
};

// The audio bar tells when the recitation is sounding.
export const setListening = (on) => {
  if (!data || on === listening) return;
  tick();
  listening = on;
  listenFrom = Date.now();
};

export const addAyahsListened = (count) => {
  if (!data || !count) return;
  today().a += count;
  saveSoon();
  pushSoon();
  rebuild();
};

const switchOwner = (userId) => {
  tick();
  save();
  const next = userId || GUEST;
  if (next === owner) return;
  const previous = data;
  const previousOwner = owner;
  owner = next;
  data = read(owner);
  if (userId) {
    // Time from before signing in moves into the account.
    const guest = previousOwner === GUEST ? previous : read(GUEST);
    Object.entries(guest.days).forEach(([key, day]) => {
      const into = data.days[key] || emptyDay();
      into.r += day.r;
      into.l += day.l;
      into.t += day.t;
      into.a += day.a;
      into.p = Array.from(new Set([...into.p, ...day.p]));
      data.days[key] = into;
      if (!data.dirty.includes(key)) data.dirty.push(key);
    });
    remove(GUEST);
    save();
    push().then(pullTime);
  } else if (previousOwner !== GUEST && previous.dirty.every((key) => key === dayKey())) {
    // Signed out: do not leave the account's history on this device
    // (it is in the account). Today's numbers have just been sent.
    remove(previousOwner);
  }
  pageTime.clear();
  rebuild();
};

export const startReadingTime = (store) => {
  if (typeof window === 'undefined') return;
  data = read(GUEST);
  rebuild();
  const now = Date.now();
  readFrom = now;
  lastActivity = now;

  const options = { capture: true, passive: true };
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((type) => {
    window.addEventListener(type, onActivity, options);
  });
  document.addEventListener('visibilitychange', () => {
    if (isVisible()) {
      readFrom = Date.now();
      lastActivity = Date.now();
      pullTime();
    } else {
      tick();
      save();
      push();
    }
  });
  window.addEventListener('pagehide', () => {
    tick();
    save();
  });
  window.addEventListener('online', () => push().then(pullTime));
  setInterval(tick, TICK);

  let lastUser = null;
  const follow = () => {
    const { auth } = store.getState();
    const id = auth.user ? auth.user.id : null;
    if (!auth.ready || id === lastUser) return;
    lastUser = id;
    switchOwner(id);
  };
  store.subscribe(follow);
  follow();
};

// Before signing out: send what is left.
export const flushReadingTime = async () => {
  tick();
  save();
  await push();
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// { days: { 'YYYY-MM-DD': { r, l, t (ms), a (ayahs), p (pages) } } }
export const useReadingTime = () => useSyncExternalStore(subscribe, () => snapshot);
