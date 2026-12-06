/*
  The letters of an Arabic word, each with the marks written on it (vowels,
  shadda, sukun, small letters and signs), so a highlight can cover part of a
  word. A regular expression rather than Intl.Segmenter, so every browser
  splits a word the same way and a saved highlight always means the same
  letters.
*/

const LETTER = /\P{M}\p{M}*/gu;

export const lettersOf = (word) => (word || '').match(LETTER) || [];

// The [from, to] letters of a highlight, when it covers only part of one word.
export const letterRange = (highlight, word) => {
  const { data } = highlight;
  if (!Array.isArray(data.letters) || data.start !== data.end) return null;
  const count = lettersOf(word).length;
  const [from, to] = data.letters;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to >= count || from > to) {
    return null;
  }
  if (from === 0 && to === count - 1) return null;
  return [from, to];
};
