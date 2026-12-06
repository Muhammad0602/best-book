import { letterRange, lettersOf } from '../lib/letters';
import { SURAHS, matchesSurahName } from '../lib/quran';

describe('letters of a word', () => {
  it('keeps each mark with its letter', () => {
    const letters = lettersOf('ٱلرَّحْمَٰنِ');
    expect(letters).toEqual(['ٱ', 'ل', 'رَّ', 'حْ', 'مَٰ', 'نِ']);
    expect(letters.join('')).toBe('ٱلرَّحْمَٰنِ');
  });

  it('reads the letters of a highlight, and ignores ranges that do not fit', () => {
    const mark = (letters, start = 0, end = 0) => ({ data: { start, end, letters } });
    expect(letterRange(mark([2, 3]), 'ٱلرَّحْمَٰنِ')).toEqual([2, 3]);
    expect(letterRange(mark([0, 5]), 'ٱلرَّحْمَٰنِ')).toBeNull();
    expect(letterRange(mark([4, 9]), 'ٱلرَّحْمَٰنِ')).toBeNull();
    expect(letterRange(mark([1, 1], 0, 2), 'ٱلرَّحْمَٰنِ')).toBeNull();
    expect(letterRange(mark(undefined), 'ٱلرَّحْمَٰنِ')).toBeNull();
  });
});

describe('surah names', () => {
  const find = (term) => SURAHS.filter((surah) => matchesSurahName(surah, term))
    .map((surah) => surah.number);

  it('finds a surah however its name is spelled', () => {
    expect(find('fatiha')).toContain(1);
    expect(find('Al-Faatiha')).toContain(1);
    expect(find('aal imraan')).toContain(3);
    expect(find('yaseen')).toContain(36);
    expect(find('ya sin')).toContain(36);
    expect(find('the cow')).toEqual([2]);
  });
});
