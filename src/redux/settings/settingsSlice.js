import { createSlice } from '@reduxjs/toolkit';

/*
  The reader's choices. Saved on the device, and in the account (Supabase
  user metadata) when somebody is signed in, so they follow the reader to
  every device. `updatedAt` decides which copy wins.
*/

export const SETTINGS_KEY = 'bestbook.settings';
export const SCALES = [0.85, 1, 1.15, 1.3, 1.5, 1.75];

// `folder`: the reciter's folder on everyayah.com, one file per ayah.
export const RECITERS = [
  { id: 'ar.alafasy', name: 'Mishary Rashid Alafasy', folder: 'Alafasy_128kbps' },
  { id: 'ar.husary', name: 'Mahmoud Khalil Al-Husary', folder: 'Husary_128kbps' },
  { id: 'ar.husarymujawwad', name: 'Al-Husary (Mujawwad)', folder: 'Husary_128kbps_Mujawwad' },
  { id: 'ar.minshawi', name: 'Mohamed Siddiq Al-Minshawi', folder: 'Minshawy_Murattal_128kbps' },
  { id: 'ar.mahermuaiqly', name: 'Maher Al-Muaiqly', folder: 'MaherAlMuaiqly128kbps' },
  { id: 'ar.hudhaify', name: 'Ali Al-Hudhaify', folder: 'Hudhaify_128kbps' },
  { id: 'ar.shaatree', name: 'Abu Bakr Ash-Shaatree', folder: 'Abu_Bakr_Ash-Shaatree_128kbps' },
  { id: 'ar.ahmedajamy', name: 'Ahmed ibn Ali Al-Ajamy', folder: 'Ahmed_ibn_Ali_al-Ajamy_128kbps_ketaballah.net' },
  { id: 'ar.muhammadayyoub', name: 'Muhammad Ayyoub', folder: 'Muhammad_Ayyoub_128kbps' },
  { id: 'ar.muhammadjibreel', name: 'Muhammad Jibreel', folder: 'Muhammad_Jibreel_128kbps' },
  // Only whole-surah recordings exist (mp3quran.net): no ayah-by-ayah playback.
  { id: 'raad.kurdi', name: 'Raad Muhammad al-Kurdi', surahAudio: 'https://cdn.mp3quran.net/audio/raad-kurdi/r1/' },
];

// Daily goal in minutes; 0: no goal.
export const GOALS = [0, 5, 10, 15, 20, 30, 45, 60];

// Memorising: how many times each ayah is played, and the playback speed.
export const REPEATS = [1, 2, 3, 5, 10, 20];
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];

export const reciterOf = (id) => RECITERS.find((reciter) => reciter.id === id) || RECITERS[0];

export const defaultSettings = {
  theme: 'auto', // 'auto' | 'light' | 'dark'
  scale: 1,
  showTranslation: false,
  translation: 'en.khattab',
  tafsir: 14,
  reciter: 'ar.alafasy',
  pageTurn: 'mushaf', // 'mushaf': swipe right for the next page; 'book': swipe left
  lastRead: null, // { surah, ayah }
  dailyGoal: 0, // minutes a day, 0: none
  repeatAyah: 1, // times each ayah is played
  speed: 1, // playback speed
  updatedAt: '',
};

const readJson = (key) => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch (error) {
    return undefined;
  }
};

// Only known keys with values of the right type are taken over.
export const cleanSettings = (input) => {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  Object.keys(defaultSettings).forEach((key) => {
    const value = input[key];
    if (value === undefined) return;
    if (key === 'lastRead') {
      if (value === null || (Number.isInteger(value.surah) && Number.isInteger(value.ayah))) {
        out.lastRead = value && { surah: value.surah, ayah: value.ayah };
      }
      return;
    }
    if (typeof value === typeof defaultSettings[key]) out[key] = value;
  });
  if (out.scale !== undefined && !SCALES.includes(out.scale)) delete out.scale;
  if (out.theme && !['auto', 'light', 'dark'].includes(out.theme)) delete out.theme;
  if (out.pageTurn && !['mushaf', 'book'].includes(out.pageTurn)) delete out.pageTurn;
  if (out.dailyGoal !== undefined && !GOALS.includes(out.dailyGoal)) delete out.dailyGoal;
  if (out.repeatAyah !== undefined && !REPEATS.includes(out.repeatAyah)) delete out.repeatAyah;
  if (out.speed !== undefined && !SPEEDS.includes(out.speed)) delete out.speed;
  if (out.reciter && !RECITERS.some((reciter) => reciter.id === out.reciter)) delete out.reciter;
  return out;
};

// Settings saved on this device, including those of earlier versions of the app.
const loadInitial = () => {
  if (typeof window === 'undefined') return defaultSettings;
  const saved = readJson(SETTINGS_KEY);
  if (saved) return { ...defaultSettings, ...cleanSettings(saved) };
  const old = {
    scale: readJson('bestbook.pref.textScale'),
    translation: readJson('bestbook.pref.translation'),
    tafsir: readJson('bestbook.pref.tafsir'),
    lastRead: readJson('bestbook.pref.lastRead'),
  };
  try {
    old.showTranslation = window.localStorage.getItem('bestbook.showTranslation') === '1';
  } catch (error) {
    // nothing saved
  }
  return { ...defaultSettings, ...cleanSettings(old) };
};

export const settingsSlice = createSlice({
  name: 'settings',
  initialState: loadInitial,
  reducers: {
    settingChanged: (state, action) => {
      const { key, value } = action.payload;
      state[key] = value;
      state.updatedAt = new Date().toISOString();
    },
    // From the account: replaces the local copy.
    settingsLoaded: (state, action) => ({ ...state, ...cleanSettings(action.payload) }),
  },
});

export const { settingChanged, settingsLoaded } = settingsSlice.actions;

export const setSetting = (key, value) => settingChanged({ key, value });

export default settingsSlice.reducer;
