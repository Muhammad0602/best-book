import { normalizeArabic } from './quran';
import { splitWords } from './geometry';

/*
  Following a recitation from memory: the words the speech recogniser heard
  are matched with the text of the Quran.

  - `locate` finds where the reader is, without being told: word pairs point
    to candidate places, and each candidate is scored by aligning the heard
    words with the text there.
  - `follow` moves along from there: each new piece of recitation is aligned
    with the words that come next, which tells which words were said, which
    were said differently and which were left out.

  Words are compared in a reduced form (no vowels, no alif, hamza forms
  folded), since the recogniser may write a word in ordinary spelling where
  the mushaf uses the Uthmani one (الصلاة / الصلوة), and with some tolerance,
  since it mishears now and then.
*/

// The reduced form of a word, for comparing.
export const wordKey = (word) => normalizeArabic(word)
  .replace(/[ءؤئ]/g, (letter) => ({ ء: '', ؤ: 'و', ئ: 'ي' }[letter]))
  .replace(/ا/g, '')
  .replace(/[^ء-ي]/g, '');

const distance = (a, b) => {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = row;
  }
  return previous[b.length];
};

// 1: the same word; 0: nothing alike.
export const similarity = (a, b) => {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (!longest) return 1;
  return 1 - distance(a, b) / longest;
};

const SAME = 0.6;
export const sameWord = (a, b) => similarity(a, b) >= SAME
  // The recogniser sometimes joins a short word to the next one (يا أيها).
  || (a.length > 3 && b.length > 1 && (a.startsWith(b) || a.endsWith(b))
    && b.length >= a.length / 2);

/*
  Alignment of heard words with the text from `from`. All heard words are
  used; the text may end anywhere. Words of the text before `free` may be
  passed over without counting as left out (the reader went back to repeat).
  Returns the score and, for every text word reached, what happened to it.
*/
// Only words of some length are taken as run together: short ones (لا, له)
// would match almost anything that way.
const joinable = (a, b) => a.length >= 3 && b.length >= 3;

const MATCH = 2;
const MISS = -1;
const EXTRA = -0.7;
const WRONG = -0.5;

export const align = (heard, text, free = 0) => {
  const n = heard.length;
  const m = text.length;
  // score[i][j]: best score with i heard words and j text words used.
  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(-Infinity));
  const step = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  score[0][0] = 0;
  for (let j = 1; j <= m; j += 1) {
    score[0][j] = score[0][j - 1] + (j <= free ? 0 : MISS);
    step[0][j] = 2;
  }
  for (let i = 1; i <= n; i += 1) {
    score[i][0] = score[i - 1][0] + EXTRA;
    step[i][0] = 3;
    for (let j = 1; j <= m; j += 1) {
      const alike = sameWord(heard[i - 1], text[j - 1]);
      const diagonal = score[i - 1][j - 1] + (alike ? MATCH : WRONG);
      const skip = score[i][j - 1] + (j <= free ? 0 : MISS);
      const extra = score[i - 1][j] + EXTRA;
      let best = diagonal;
      let move = alike ? 1 : 4;
      if (skip > best) {
        best = skip;
        move = 2;
      }
      if (extra > best) {
        best = extra;
        move = 3;
      }
      // Two words run together into one (البصاكرتين), or one word heard as two.
      if (j > 1 && score[i - 1][j - 2] + 2 * MATCH > best
        && joinable(text[j - 2], text[j - 1])
        && similarity(heard[i - 1], text[j - 2] + text[j - 1]) >= 0.75) {
        best = score[i - 1][j - 2] + 2 * MATCH;
        move = 5;
      }
      if (i > 1 && score[i - 2][j - 1] + MATCH > best
        && joinable(heard[i - 2], heard[i - 1])
        && similarity(heard[i - 2] + heard[i - 1], text[j - 1]) >= 0.75) {
        best = score[i - 2][j - 1] + MATCH;
        move = 6;
      }
      score[i][j] = best;
      step[i][j] = move;
    }
  }
  // Every heard word is used; the text may stop anywhere after `free`.
  let end = 0;
  for (let j = 1; j <= m; j += 1) if (score[n][j] > score[n][end]) end = j;
  const result = new Array(end).fill(null);
  let matched = 0;
  let i = n;
  let j = end;
  while (i > 0 || j > 0) {
    const move = step[i][j];
    if (move === 1 || move === 4) {
      result[j - 1] = move === 1 ? { status: 'ok', heard: i - 1 } : { status: 'wrong', heard: i - 1 };
      if (move === 1) matched += 1;
      i -= 1;
      j -= 1;
    } else if (move === 2) {
      result[j - 1] = { status: 'missed' };
      j -= 1;
    } else if (move === 5) {
      result[j - 1] = { status: 'ok', heard: i - 1 };
      result[j - 2] = { status: 'ok', heard: i - 1 };
      matched += 2;
      i -= 1;
      j -= 2;
    } else if (move === 6) {
      result[j - 1] = { status: 'ok', heard: i - 1 };
      matched += 1;
      i -= 2;
      j -= 1;
    } else {
      i -= 1;
    }
  }
  return {
    score: score[n][end], end, words: result, matched,
  };
};

/*
  The whole text as one list of words: { surah, ayah, word (index in the
  ayah as shown), key }. Signs that are not said (۞) are left out.
*/
export const buildIndex = (surahs) => {
  const words = [];
  const ayahStart = [];
  surahs.forEach((ayahs, surahIndex) => {
    ayahStart.push([]);
    ayahs.forEach((text, ayahIndex) => {
      ayahStart[surahIndex].push(words.length);
      splitWords(text).forEach((word, index) => {
        const key = wordKey(word);
        if (key) {
          words.push({
            surah: surahIndex + 1, ayah: ayahIndex + 1, word: index, key,
          });
        }
      });
    });
  });
  const pairs = new Map();
  for (let p = 0; p + 1 < words.length; p += 1) {
    const pair = `${words[p].key} ${words[p + 1].key}`;
    const list = pairs.get(pair);
    if (list) {
      if (list.length < 400) list.push(p);
    } else pairs.set(pair, [p]);
  }
  const counts = new Map();
  words.forEach((word) => counts.set(word.key, (counts.get(word.key) || 0) + 1));
  const rare = new Map();
  words.forEach((word, p) => {
    if (counts.get(word.key) > 30) return;
    const list = rare.get(word.key);
    if (list) list.push(p); else rare.set(word.key, [p]);
  });
  return {
    words, ayahStart, pairs, rare,
  };
};

const keysOf = (index, from, count) => index.words
  .slice(Math.max(0, from), Math.max(0, from) + count)
  .map((word) => word.key);

// Said before reciting and not part of the text being looked for.
const OPENINGS = ['أعوذ بالله من الشيطان الرجيم', 'بسم الله الرحمن الرحيم']
  .map((text) => text.split(' ').map(wordKey));

export const stripOpenings = (heard) => {
  let rest = heard;
  let basmala = false;
  OPENINGS.forEach((opening, which) => {
    if (rest.length < opening.length) return;
    const { matched } = align(rest.slice(0, opening.length + 1), opening);
    if (matched >= opening.length - 1) {
      const cut = rest.findIndex((word, k) => k >= opening.length - 1
        && sameWord(word, opening[opening.length - 1]));
      rest = rest.slice(cut >= 0 ? cut + 1 : opening.length);
      if (which === 1) basmala = true;
    }
  });
  return { rest, basmala };
};

/*
  Where the heard words come from. Resolves to { position, score, sure }
  or null; `sure` is false while another place fits just as well.
*/
export const locate = (index, heard, share = 0.5) => {
  if (heard.length < 2) return null;
  const votes = new Map();
  const vote = (start) => {
    if (start < 0) return;
    votes.set(start, (votes.get(start) || 0) + 1);
  };
  for (let k = 0; k + 1 < heard.length; k += 1) {
    (index.pairs.get(`${heard[k]} ${heard[k + 1]}`) || []).forEach((p) => vote(p - k));
  }
  heard.forEach((key, k) => {
    (index.rare.get(key) || []).forEach((p) => vote(p - k));
  });
  // The best supported starts, each a few words either way.
  const candidates = [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 60)
    .map(([start]) => start);
  let best = null;
  let second = null;
  candidates.forEach((start) => {
    const from = Math.max(0, start - 3);
    const text = keysOf(index, from, heard.length + 8);
    const { score, words, matched } = align(heard, text, 3);
    const first = words.findIndex((word) => word && word.status === 'ok');
    if (first < 0) return;
    const position = from + first;
    const found = {
      position, score, matched, end: from + words.length,
    };
    if (!best || score > best.score) {
      if (best && best.position !== position) second = best;
      best = found;
    } else if (position !== best.position && (!second || score > second.score)) {
      second = found;
    }
  });
  if (!best || best.matched < Math.min(3, heard.length) || best.matched < heard.length * share) {
    return null;
  }
  // Another place with the same words (a refrain): not sure yet.
  const sure = !second || best.score - second.score >= 2;
  return { ...best, sure };
};

export { keysOf };

/*
  One recitation: finds the place, then follows. `feed` takes the text of
  each piece the recogniser heard and returns what changed.

  status: Map(global word -> { status: 'ok' | 'wrong' | 'missed', heard? })
  sections: [{ start, end }] — `end` is the next word expected; a new section
  begins when the reader moves elsewhere.
*/
const AHEAD = 40;
const BEHIND = 8;
const SKIP_AYAHS = 2; // a gap of up to this many ayahs counts as left out

// How a word is shown: 'ok', 'check' (heard differently, or one or two
// words not heard: the listener may have misheard) or 'left' (three or more
// words in a row not said: really left out).
export const LEFT_OUT_RUN = 3;
export const shownStatus = (status, g) => {
  const entry = status.get(g);
  if (!entry) return null;
  if (entry.status === 'ok') return 'ok';
  if (entry.status === 'wrong') return 'check';
  let run = 1;
  for (let k = g - 1; run < LEFT_OUT_RUN && (status.get(k) || {}).status === 'missed'; k -= 1) run += 1;
  for (let k = g + 1; run < LEFT_OUT_RUN && (status.get(k) || {}).status === 'missed'; k += 1) run += 1;
  return run >= LEFT_OUT_RUN ? 'left' : 'check';
};

export const createRecitation = (index) => {
  const status = new Map();
  const sections = [];
  let pending = [];
  let pendingText = [];
  let searching = true;
  let unclear = 0;
  // While searching: words heard so far that were let go (only the latest
  // are kept), and the last guess of where word 0 of the recitation was.
  let dropped = 0;
  let guess = null;
  const NEAR = 6; // words: two guesses this close agree

  const current = () => sections[sections.length - 1];

  const apply = (from, result, heardText, pointer) => {
    let changed = 0;
    result.words.forEach((entry, t) => {
      if (!entry) return;
      const g = from + t;
      const before = status.get(g);
      if (g < pointer) {
        // Said again after a slip: corrected.
        if (entry.status === 'ok' && before && before.status !== 'ok') {
          status.set(g, { status: 'ok', corrected: true });
          changed += 1;
        }
        return;
      }
      const next = { status: entry.status };
      if (entry.status === 'wrong') next.heard = heardText[entry.heard];
      status.set(g, next);
      changed += 1;
    });
    return changed;
  };

  // `slack`: the place is only roughly known (found from words heard later):
  // the text is matched from up to this many words either way, and the
  // section begins at the first word that was really said.
  const startAt = (position, keys, texts, basmala, slack = 0) => {
    let start = position;
    // Al-Fatiha begins with the basmala as its first ayah.
    if (basmala && index.words[start].surah === 1 && index.words[start].ayah === 2) start = 0;
    searching = false;
    pending = [];
    pendingText = [];
    dropped = 0;
    guess = null;
    // After a basmala said at the start of Al-Fatiha, carry on from 1:2.
    const from = Math.max(0, (start === 0 && basmala ? 4 : start) - slack);
    const result = align(keys, keysOf(index, from, keys.length + AHEAD + slack * 2), slack * 2);
    if (slack) {
      const first = result.words.findIndex((word) => word && word.status === 'ok');
      if (first >= 0) start = from + first;
    }
    sections.push({ start, end: start });
    apply(from, result, texts, from);
    // Text before the first word said is not part of this recitation.
    for (let g = from; g < start; g += 1) status.delete(g);
    if (start === 0 && basmala) {
      // The basmala was said: count it.
      for (let g = 0; g < 4; g += 1) status.set(g, { status: 'ok' });
    }
    current().end = Math.max(from + result.end, current().end);
  };

  const feed = (text) => {
    const texts = splitWords(text).filter((word) => wordKey(word));
    const keys = texts.map(wordKey);
    if (!keys.length) return { changed: false };

    if (searching) {
      pending.push(...keys);
      pendingText.push(...texts);
      const { rest, basmala } = stripOpenings(pending);
      const restText = pendingText.slice(pending.length - rest.length);
      const opening = pending.length - rest.length;
      // The first words, and the latest ones: a few misheard words at the
      // start must not hide the place for good.
      const windows = rest.length > 25 ? [0, rest.length - 25] : [0];
      if (rest.length > 12 && rest.length <= 25) windows.push(rest.length - 12);
      const guesses = [];
      for (let w = 0; w < windows.length && rest.length >= 3; w += 1) {
        const at = windows[w];
        const part = rest.slice(at, at + 25);
        const found = locate(index, part, 0.35);
        if (found) {
          // Where word 0 of all that was heard would be, by this guess.
          const zero = found.position - (dropped + opening + at);
          // Two guesses agree (now and before, or two parts heard now).
          const agrees = [guess, ...guesses].some(
            (other) => other !== null && Math.abs(zero - other) <= NEAR,
          );
          const confident = found.matched >= part.length * 0.5
            && (found.sure || part.length >= 20);
          if (confident || (agrees && found.matched >= 3)) {
            if (at === 0) {
              startAt(found.position, rest, restText, basmala);
            } else {
              // Found from later words: the earlier ones may be the start.
              startAt(Math.max(0, found.position - at), rest, restText, false, Math.min(at, 30));
            }
            return { changed: true, located: true };
          }
          guesses.push(zero);
        }
      }
      if (guesses.length) guess = guesses[guesses.length - 1];
      if (pending.length > 50) {
        dropped += pending.length - 30;
        pending = pending.slice(-30);
        pendingText = pendingText.slice(-30);
      }
      return { changed: false, searching: true };
    }

    const section = current();
    const pointer = section.end;
    const from = Math.max(section.start, pointer - BEHIND);
    const ahead = pointer - from + keys.length + AHEAD;
    const result = align(keys, keysOf(index, from, ahead), pointer - from);
    const good = result.matched >= Math.max(1, Math.ceil(keys.length * 0.4));
    if (!good && keys.length >= 3) {
      // Not what comes next: maybe the reader moved on to another place.
      const found = locate(index, keys.slice(0, 25));
      if (found && found.sure) {
        const gapAyahs = index.words[found.position].surah === index.words[pointer].surah
          ? index.words[found.position].ayah - index.words[pointer].ayah
          : Infinity;
        if (found.position > pointer && gapAyahs <= SKIP_AYAHS) {
          for (let g = pointer; g < found.position; g += 1) status.set(g, { status: 'missed' });
          const ahead = align(keys, keysOf(index, found.position, keys.length + AHEAD), 0);
          apply(found.position, ahead, texts, found.position);
          section.end = found.position + ahead.end;
        } else {
          startAt(found.position, keys, texts, false);
        }
        unclear = 0;
        return { changed: true, moved: true };
      }
      unclear += 1;
      return { changed: false, unclear: true };
    }
    if (!good) return { changed: false, unclear: true };
    unclear = 0;
    apply(from, result, texts, pointer);
    section.end = Math.max(pointer, from + result.end);
    return { changed: true };
  };

  return {
    feed,
    status,
    sections,
    isSearching: () => searching,
    unclearCount: () => unclear,
  };
};
