import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { BiMicrophone, BiStop } from 'react-icons/bi';
import {
  SURAHS, arabicNumber, loadAllArabic, reference,
} from '../lib/quran';
import { splitWords } from '../lib/geometry';
import { buildIndex, createRecitation, shownStatus } from '../lib/recite';
import {
  loadRecogniser, micInfo, onRecogniser, startListening, transcribe,
} from '../lib/listen';

let indexPromise = null;
const loadIndex = () => {
  if (!indexPromise) {
    indexPromise = loadAllArabic()
      .then((surahs) => ({ index: buildIndex(surahs.map((s) => s.ayahs)), surahs }))
      .catch((error) => {
        indexPromise = null;
        throw error;
      });
  }
  return indexPromise;
};

const MB = 1048576;
const STUCK = 6000; // ms without progress before a hint is offered
const LOG_SIZE = 40;

// What happened to a piece, in a few words, for the "What it heard" view.
const outcomeOf = (result, error) => {
  if (error) return `error: ${error}`;
  if (result.located) return 'found the place';
  if (result.moved) return 'moved to another place';
  if (result.searching) return 'still finding the place';
  if (result.unclear) return 'did not fit';
  if (result.changed) return 'followed';
  return 'nothing heard';
};
const LONGEST = 25; // seconds of recitation sent to the listener at once

// The words of one ayah as they stand in this recitation.
function AyahWords({
  surah, ayah, text, index, recitation, revealed, upTo, onHeard,
}) {
  const shown = splitWords(text);
  // Display word -> global word number.
  const globals = useMemo(() => {
    const map = new Map();
    const first = index.ayahStart[surah - 1][ayah - 1];
    for (let g = first; g < index.words.length; g += 1) {
      const word = index.words[g];
      if (word.surah !== surah || word.ayah !== ayah) break;
      map.set(word.word, g);
    }
    return map;
  }, [index, surah, ayah]);
  return (
    <p className="recite-ayah" dir="rtl" lang="ar">
      {shown.map((word, k) => {
        const g = globals.get(k);
        const key = `${surah}:${ayah}:${k}`;
        if (g === undefined) return <span key={key}>{`${word} `}</span>;
        const entry = recitation.status.get(g);
        const shown = shownStatus(recitation.status, g);
        if (shown === 'check') {
          return (
            <React.Fragment key={key}>
              <button
                type="button"
                className="rw check"
                onClick={() => onHeard(word, entry.status === 'wrong' ? entry.heard : '')}
              >
                {word}
              </button>
              {' '}
            </React.Fragment>
          );
        }
        if (shown) {
          return <span key={key} className={`rw ${shown}${entry.corrected ? ' corrected' : ''}`}>{`${word} `}</span>;
        }
        if (revealed.has(g)) return <span key={key} className="rw hint">{`${word} `}</span>;
        if (g < upTo) return <span key={key}>{`${word} `}</span>;
        // Not said yet: its place is kept, the word itself is hidden.
        return <span key={key} className="rw hidden" aria-hidden="true">{`${word} `}</span>;
      })}
      <span className="recite-number">{arabicNumber(ayah)}</span>
    </p>
  );
}

AyahWords.propTypes = {
  surah: PropTypes.number.isRequired,
  ayah: PropTypes.number.isRequired,
  text: PropTypes.string.isRequired,
  index: PropTypes.shape({
    ayahStart: PropTypes.arrayOf(PropTypes.arrayOf(PropTypes.number)),
    words: PropTypes.arrayOf(PropTypes.shape({
      surah: PropTypes.number, ayah: PropTypes.number, word: PropTypes.number,
    })),
  }).isRequired,
  recitation: PropTypes.shape({ status: PropTypes.instanceOf(Map) }).isRequired,
  revealed: PropTypes.instanceOf(Set).isRequired,
  upTo: PropTypes.number.isRequired,
  onHeard: PropTypes.func.isRequired,
};

function Recite() {
  const [data, setData] = useState(null);
  const [recogniser, setRecogniser] = useState({ state: 'idle', progress: { loaded: 0, total: 0 } });
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(0);
  const [level, setLevel] = useState(0);
  const [, setVersion] = useState(0);
  const [message, setMessage] = useState('');
  const [revealed, setRevealed] = useState(() => new Set());
  const [lastProgress, setLastProgress] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [log, setLog] = useState([]);
  const recitationRef = useRef(null);
  const stopRef = useRef(null);
  const piecesRef = useRef([]);
  const carryRef = useRef(null);
  const runningRef = useRef(false);
  const wakeRef = useRef(null);

  useEffect(() => onRecogniser(setRecogniser), []);
  useEffect(() => {
    loadIndex().then(setData).catch(() => setMessage('The Quran text could not be loaded.'));
  }, []);
  useEffect(() => () => {
    if (stopRef.current) stopRef.current();
    if (wakeRef.current) wakeRef.current.release().catch(() => {});
  }, []);
  // A clock for offering a hint when the reader is stuck.
  useEffect(() => {
    if (!listening) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [listening]);

  const recitation = recitationRef.current;
  const refresh = () => setVersion((v) => v + 1);

  // Pieces wait here while the listener is busy; waiting pieces are joined
  // (up to LONGEST seconds), since each run costs about the same whatever
  // its length. So a slower phone answers later, but never falls behind.
  const pump = useCallback(async () => {
    if (runningRef.current || !piecesRef.current.length) return;
    runningRef.current = true;
    try {
      const take = carryRef.current ? [carryRef.current] : [];
      carryRef.current = null;
      let length = take.length ? take[0].length : 0;
      while (piecesRef.current.length
        && (!take.length || length + piecesRef.current[0].length <= LONGEST * 16000)) {
        const piece = piecesRef.current.shift();
        take.push(piece);
        length += piece.length;
      }
      setBusy(piecesRef.current.length + 1);
      const audio = new Float32Array(length);
      let at = 0;
      take.forEach((piece) => {
        audio.set(piece, at);
        at += piece.length;
      });
      const { text, ms, error } = await transcribe(audio);
      const result = recitationRef.current ? recitationRef.current.feed(text) : {};
      setLog((list) => [...list, {
        id: Date.now() + Math.random(),
        seconds: length / 16000,
        ms,
        text,
        outcome: outcomeOf(result, error),
      }].slice(-LOG_SIZE));
      if (error) {
        setMessage(`The listener had a problem: ${error}`);
      } else if (result.changed) {
        setLastProgress(Date.now());
        setMessage('');
      } else if (result.searching) {
        setMessage('Finding the place… keep reciting.');
      } else if (result.unclear && length < 4 * 16000) {
        // Often a word cut in two at a pause: heard again with what follows.
        carryRef.current = audio;
      } else if (result.unclear) {
        setMessage('That part was not clear. Carry on, or say it again.');
      }
    } catch (error) {
      // Skipped; the next piece carries on.
    } finally {
      runningRef.current = false;
      setBusy(piecesRef.current.length);
      refresh();
    }
    pump();
  }, []);

  const handlePiece = useCallback((audio) => {
    piecesRef.current.push(audio);
    setBusy(piecesRef.current.length + (runningRef.current ? 1 : 0));
    pump();
  }, [pump]);

  const stop = () => {
    if (stopRef.current) stopRef.current();
    stopRef.current = null;
    setListening(false);
    setLevel(0);
    if (wakeRef.current) {
      wakeRef.current.release().catch(() => {});
      wakeRef.current = null;
    }
  };

  const start = async () => {
    if (!data) return;
    loadRecogniser();
    recitationRef.current = createRecitation(data.index);
    piecesRef.current = [];
    carryRef.current = null;
    setLog([]);
    setRevealed(new Set());
    setMessage('');
    refresh();
    try {
      stopRef.current = await startListening({ onPiece: handlePiece, onLevel: setLevel });
      setListening(true);
      setLastProgress(Date.now());
      if (navigator.wakeLock) {
        navigator.wakeLock.request('screen').then((lock) => { wakeRef.current = lock; }).catch(() => {});
      }
    } catch (error) {
      const denied = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
      setMessage(denied
        ? 'The app needs the microphone to follow your recitation. Allow it in your browser and try again.'
        : `The microphone could not start: ${error && error.message ? error.message : error}`);
    }
  };

  const sections = recitation ? recitation.sections : [];
  const section = sections[sections.length - 1];
  const searching = recitation && recitation.isSearching();
  const nextWord = section ? section.end : null;

  const hint = () => {
    if (nextWord === null || !data || nextWord >= data.index.words.length) return;
    setRevealed((set) => {
      const next = new Set(set);
      let g = nextWord;
      while (next.has(g) && g < nextWord + 30) g += 1;
      next.add(g);
      return next;
    });
    setLastProgress(Date.now());
  };

  // Mistakes so far, for the summary.
  const summary = useMemo(() => {
    if (!recitation || !data) return null;
    let words = 0;
    const check = [];
    const left = [];
    recitation.status.forEach((entry, g) => {
      words += 1;
      const place = data.index.words[g];
      const shown = shownStatus(recitation.status, g);
      if (shown === 'check') check.push(place);
      if (shown === 'left') left.push(place);
    });
    const ayahsOf = (list) => [...new Map(list.map((p) => [`${p.surah}:${p.ayah}`, p])).values()];
    return {
      words, check, left, checkAyahs: ayahsOf(check), leftAyahs: ayahsOf(left),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recitation, data, busy, revealed]);

  const loadingModel = recogniser.state === 'loading';
  const { loaded, total } = recogniser.progress;
  const stuck = listening && section && !busy && now - lastProgress > STUCK;

  let status = 'Tap Recite and start from any ayah. The app finds where you are and follows you.';
  if (loadingModel) {
    status = total
      ? `Getting the listener ready (first time only): ${Math.round(loaded / MB)} of ${Math.round(total / MB)} MB`
      : 'Getting the listener ready…';
  } else if (recogniser.state === 'error') {
    status = `The listener could not start: ${recogniser.error}`;
  } else if (listening && searching) {
    status = busy ? 'Listening… finding the place.' : 'Listening… start reciting.';
  } else if (listening && section) {
    const place = data.index.words[Math.min(section.end, data.index.words.length - 1)];
    status = `Following you: ${SURAHS[place.surah - 1].englishName}, ayah ${place.ayah}`;
  } else if (!listening && busy) {
    status = 'Checking the last part…';
  }

  // The ayahs of each section, up to the one being recited.
  const renderSection = (part, k) => {
    const first = data.index.words[part.start];
    const lastIndex = Math.min(part.end, data.index.words.length - 1);
    const lastWord = data.index.words[Math.max(part.start, lastIndex)];
    // The last word said (the next ayah may already be shown, still hidden).
    const said = data.index.words[Math.max(part.start, Math.min(part.end - 1, lastIndex))];
    const ayahs = [];
    let s = first.surah;
    let a = first.ayah;
    // While listening, the ayah being recited is shown too (still hidden).
    const until = listening ? lastWord : said;
    while (s < until.surah || (s === until.surah && a <= until.ayah)) {
      ayahs.push([s, a]);
      a += 1;
      if (a > SURAHS[s - 1].numberOfAyahs) {
        s += 1;
        a = 1;
      }
    }
    return (
      <section className="recite-section" key={part.start}>
        <h2>
          {`${SURAHS[first.surah - 1].englishName} · ${first.surah}:${first.ayah}`}
          {(said.surah !== first.surah || said.ayah !== first.ayah)
            && `–${said.surah !== first.surah ? `${said.surah}:` : ''}${said.ayah}`}
          {k < sections.length - 1 && <small> · then you moved on</small>}
        </h2>
        {ayahs.map(([surah, ayah]) => (
          <AyahWords
            key={`${surah}:${ayah}`}
            surah={surah}
            ayah={ayah}
            text={data.surahs[surah - 1].ayahs[ayah - 1]}
            index={data.index}
            recitation={recitation}
            revealed={revealed}
            upTo={part.end}
            onHeard={(word, heard) => setMessage(heard
              ? `For “${word}” the listener heard “${heard}”.`
              : `The listener did not hear “${word}”.`)}
          />
        ))}
      </section>
    );
  };

  const done = recitation && !listening && !busy && summary && summary.words > 0;

  return (
    <div className="recite-page">
      <h1>Recite from memory</h1>
      <p className="recite-intro">
        Recite from anywhere in the Quran. The app finds the place, follows you,
        and shows words you said differently or left out. Your voice stays on
        this phone.
      </p>

      <div className="recite-controls">
        <button
          type="button"
          className={`recite-button${listening ? ' on' : ''}`}
          style={{ '--level': level }}
          onClick={listening ? stop : start}
          disabled={!data || loadingModel}
          aria-pressed={listening}
        >
          {listening ? <BiStop aria-hidden="true" /> : <BiMicrophone aria-hidden="true" />}
          <span>{listening ? 'Stop' : 'Recite'}</span>
        </button>
        <p className="recite-status" role="status">{status}</p>
        {loadingModel && total > 0 && (
          <span className="download-bar recite-progress" aria-hidden="true">
            <span style={{ width: `${Math.round((loaded / total) * 100)}%` }} />
          </span>
        )}
        {message && <p className="recite-message">{message}</p>}
      </div>

      {recitation && data && sections.map(renderSection)}

      {listening && section && (
        <div className="recite-tools">
          <button type="button" className={`plain-button secondary small${stuck ? ' pulse' : ''}`} onClick={hint}>
            {stuck ? 'Stuck? Show the next word' : 'Hint: next word'}
          </button>
        </div>
      )}

      {done && (
        <section className="recite-summary" aria-label="Summary">
          <h2>How it went</h2>
          <p>
            {`${summary.words} words followed`}
            {summary.check.length === 0 && summary.left.length === 0
              ? ' · no mistakes found. Well done!'
              : ''}
          </p>
          {summary.checkAyahs.length > 0 && (
            <p>
              <span className="rw check">Words to check</span>
              {' in '}
              {summary.checkAyahs.map((p, k) => (
                <React.Fragment key={`w${p.surah}:${p.ayah}`}>
                  {k > 0 && ', '}
                  <Link to={`/Details/${p.surah}?ayah=${p.ayah}`}>{reference(p.surah, p.ayah)}</Link>
                </React.Fragment>
              ))}
            </p>
          )}
          {summary.leftAyahs.length > 0 && (
            <p>
              <span className="rw left">Left out</span>
              {' in '}
              {summary.leftAyahs.map((p, k) => (
                <React.Fragment key={`m${p.surah}:${p.ayah}`}>
                  {k > 0 && ', '}
                  <Link to={`/Details/${p.surah}?ayah=${p.ayah}`}>{reference(p.surah, p.ayah)}</Link>
                </React.Fragment>
              ))}
            </p>
          )}
          <p className="setting-hint">
            The listener can mishear now and then, so a word to check may have
            been right. Tap it to see what was heard.
          </p>
        </section>
      )}

      {recitation && (
        <details className="recite-log">
          <summary>What it heard (test version)</summary>
          <p className="setting-hint">
            {`Listener: ${recogniser.engine || '—'} · microphone: ${micInfo.rate ? `${micInfo.rate} Hz, ${micInfo.state}` : 'not started'}`}
            {` · pieces made: ${micInfo.pieces}`}
          </p>
          {listening && (
            <p className="setting-hint">
              {`Sound level now ${micInfo.level.toFixed(4)} · loudest in 3 s ${micInfo.loudest.toFixed(4)} · background ${micInfo.noise.toFixed(4)} · blocks ${micInfo.blocks}`}
            </p>
          )}
          {log.length === 0 && <p className="setting-hint">Nothing heard yet.</p>}
          <ol>
            {log.map((entry) => (
              <li key={entry.id}>
                <span className="log-meta">
                  {`${entry.seconds.toFixed(1)} s of sound · ${entry.ms ? `${(entry.ms / 1000).toFixed(1)} s to recognise` : '—'} · ${entry.outcome}`}
                </span>
                <span className="log-text" lang="ar" dir="rtl">{entry.text || '(no words)'}</span>
              </li>
            ))}
          </ol>
        </details>
      )}

      {recitation && !listening && !busy && summary && summary.words === 0 && !loadingModel && (
        <p className="recite-message">
          The place was not found. Recite a little more clearly, or a few words
          longer, and try again.
        </p>
      )}
    </div>
  );
}

export default Recite;
