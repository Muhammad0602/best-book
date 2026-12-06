import fs from 'fs';
import path from 'path';
import {
  buildIndex, createRecitation, locate, wordKey,
} from '../lib/recite';

const surahs = Array.from({ length: 114 }, (_, i) => JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'quran', `${i + 1}.json`), 'utf8'),
));
const index = buildIndex(surahs);
const keys = (text) => text.split(' ').map(wordKey);
const placeOf = (position) => {
  const word = index.words[position];
  return `${word.surah}:${word.ayah}:${word.word}`;
};
// What the recogniser writes: ordinary spelling, with vowels.
const KURSI = 'اللَّهُ لَا إِلَهَ إِلَّا هُوَ الْحَيُّ الْقَيُّومُ لَا تَأْخُذُهُ سِنَةٌ وَلَا نَوْمٌ';
const IKHLAS = [
  'قُلْ هُوَ اللَّهُ أَحَدٌ',
  'اللَّهُ الصَّمَدُ',
  'لَمْ يَلِدْ وَلَمْ يُولَدْ',
  'وَلَمْ يَكُنْ لَهُ كُفُوًا أَحَدٌ',
];

const statusOf = (recitation, surah, ayah) => index.words
  .map((word, g) => ({ word, g }))
  .filter(({ word }) => word.surah === surah && word.ayah === ayah)
  .map(({ g }) => (recitation.status.get(g) || {}).status || '-');

describe('following a recitation', () => {
  it('finds Ayat al-Kursi, not Al Imran 3:2, which starts the same way', () => {
    const start = locate(index, keys('الله لا اله الا هو الحي القيوم'));
    expect(start.sure).toBe(false);
    const found = locate(index, keys(KURSI));
    expect(found.sure).toBe(true);
    expect(placeOf(found.position)).toBe('2:255:0');
  });

  it('finds a place from the middle of an ayah, in ordinary spelling', () => {
    const found = locate(index, keys('وَأَقِيمُوا الصَّلَاةَ وَآتُوا الزَّكَاةَ وَارْكَعُوا مَعَ الرَّاكِعِينَ'));
    expect(placeOf(found.position)).toBe('2:43:0');
  });

  it('follows a whole surah after the basmala', () => {
    const recitation = createRecitation(index);
    recitation.feed('أَعُوذُ بِاللَّهِ مِنَ الشَّيْطَانِ الرَّجِيمِ بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ');
    IKHLAS.forEach((ayah) => recitation.feed(ayah));
    expect(recitation.isSearching()).toBe(false);
    [1, 2, 3, 4].forEach((ayah) => {
      expect(statusOf(recitation, 112, ayah).every((s) => s === 'ok')).toBe(true);
    });
  });

  it('tells which ayah was left out', () => {
    const recitation = createRecitation(index);
    recitation.feed(IKHLAS[0]);
    recitation.feed(IKHLAS[1]);
    recitation.feed(IKHLAS[3]);
    expect(statusOf(recitation, 112, 2)).toEqual(['ok', 'ok']);
    expect(statusOf(recitation, 112, 3).every((s) => s === 'missed')).toBe(true);
    expect(statusOf(recitation, 112, 4).every((s) => s === 'ok')).toBe(true);
  });

  it('marks a word said differently, and a word left out', () => {
    const recitation = createRecitation(index);
    recitation.feed('الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ الرَّحْمَنِ الرَّحِيمِ');
    recitation.feed('مَالِكِ يَوْمِ الدِّينِ إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ');
    // "المستقيم" said as "العظيم"; "غير" left out.
    recitation.feed('اهْدِنَا الصِّرَاطَ الْعَظِيمَ صِرَاطَ الَّذِينَ أَنْعَمْتَ عَلَيْهِمْ الْمَغْضُوبِ عَلَيْهِمْ');
    expect(statusOf(recitation, 1, 6)).toEqual(['ok', 'ok', 'wrong']);
    expect(statusOf(recitation, 1, 7).slice(0, 6)).toEqual(['ok', 'ok', 'ok', 'ok', 'missed', 'ok']);
  });

  it('counts a word as corrected when the reader goes back and says it right', () => {
    const recitation = createRecitation(index);
    recitation.feed('قُلْ هُوَ اللَّهُ أَحَدٌ اللَّهُ الْوَاحِدُ');
    expect(statusOf(recitation, 112, 2)).toEqual(['ok', 'wrong']);
    recitation.feed('اللَّهُ الصَّمَدُ لَمْ يَلِدْ وَلَمْ يُولَدْ');
    expect(statusOf(recitation, 112, 2)).toEqual(['ok', 'ok']);
    expect(statusOf(recitation, 112, 3).every((s) => s === 'ok')).toBe(true);
  });
});

describe('words run together', () => {
  it('counts two words heard as one as both said', () => {
    const recitation = createRecitation(index);
    recitation.feed('ثُمَّ ارْجِعِ الْبَصَاكَرَّتَيْنِ يَنْقَلِبْ إِلَيْكَ الْبَصَرُ خَاسِئًا وَهُوَ حَسِيرٌ');
    expect(statusOf(recitation, 67, 4).every((s) => s === 'ok')).toBe(true);
  });
});

describe('finding the place in a real recitation', () => {
  const mulk = surahs[66].join(' ').split(' ');
  const pieces = (words, size) => Array.from(
    { length: Math.ceil(words.length / size) },
    (_, k) => words.slice(k * size, (k + 1) * size).join(' '),
  );

  it('is not put off by misheard words at the start', () => {
    const recitation = createRecitation(index);
    // Noise or a cough heard as words, then Al-Mulk from ayah 3.
    recitation.feed('ممم اه بلا بلا هممم اووه شش ححح ممم اه بلا بلا هممم اووه شش');
    const from = surahs[66].slice(0, 2).join(' ').split(' ').length;
    pieces(mulk.slice(from, from + 40), 8).forEach((piece) => recitation.feed(piece));
    expect(recitation.isSearching()).toBe(false);
    expect(placeOf(recitation.sections[0].start).startsWith('67:3')).toBe(true);
  });

  it('shows the recitation from where it began, even when found late', () => {
    const recitation = createRecitation(index);
    const yasin = surahs[35].join(' ').split(' ');
    // Ya-Sin from ayah 1; the first 30 words mostly misheard.
    const heard = yasin.slice(0, 60).map((word, k) => (k < 30 && k % 4 !== 0 ? 'ممم' : word));
    pieces(heard, 8).forEach((piece) => recitation.feed(piece));
    expect(recitation.isSearching()).toBe(false);
    const start = index.words[recitation.sections[0].start];
    expect(start.surah).toBe(36);
    expect(start.ayah).toBeLessThanOrEqual(2);
  });

  it('finds the place when many words are misheard', () => {
    const recitation = createRecitation(index);
    // Every third word heard wrong.
    const noisy = mulk.slice(30, 90).map((word, k) => (k % 3 === 2 ? 'ممم' : word));
    pieces(noisy, 8).forEach((piece) => recitation.feed(piece));
    expect(recitation.isSearching()).toBe(false);
    const start = index.words[recitation.sections[0].start];
    expect(start.surah).toBe(67);
  });
});
