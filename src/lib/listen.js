/*
  Listening for the "Recite" check.

  The microphone is read on the device and cut into pieces at the reader's
  pauses (or every few seconds in a long stretch without one); each piece
  goes to the speech recogniser in a worker (public/recite-worker.js). The
  recording is never stored or sent anywhere.
*/

const RATE = 16000;
const FRAME = 480; // 30 ms
const PAUSE = 0.6; // seconds of quiet that end a piece
const LONGEST = 9; // seconds: a piece is cut at its quietest moment after this
const PRE_ROLL = 0.25;

let worker = null;
let workerState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
const workerListeners = new Set();
let pendingId = 0;
const waiting = new Map();
let lastProgress = { loaded: 0, total: 0 };
let lastError = '';
let engine = '';

const emit = () => workerListeners.forEach((listener) => listener({
  state: workerState, progress: lastProgress, error: lastError, engine,
}));

// iPhone, iPad and Safari: WebGPU there is new and has failed silently while
// recognising, so the CPU is used.
const appleWebKit = () => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
  return /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i.test(ua);
};

// Some phones have no WebGPU, or it fails: then everything runs on the CPU.
const gpuOptions = () => (typeof navigator !== 'undefined' && navigator.gpu && !appleWebKit()
  ? {
    device: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' },
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
  }
  : {});

const startWorker = (options) => {
  engine = options.device ? 'WebGPU' : 'CPU';
  worker = new Worker(`${process.env.PUBLIC_URL}/recite-worker.js`, { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      lastProgress = { loaded: data.loaded, total: data.total };
      emit();
    } else if (data.type === 'ready') {
      workerState = 'ready';
      emit();
    } else if (data.type === 'error') {
      if (options.device) {
        // WebGPU did not work here: try again on the CPU.
        worker.terminate();
        waiting.forEach((resolve) => resolve({ text: '' }));
        waiting.clear();
        startWorker({});
        return;
      }
      workerState = 'error';
      lastError = data.message;
      emit();
    } else if (data.type === 'result') {
      const resolve = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error && options.device) {
        // WebGPU loaded but fails while recognising: carry on with the CPU.
        if (resolve) resolve(data);
        worker.terminate();
        waiting.forEach((other) => other({ text: '', error: data.error }));
        waiting.clear();
        workerState = 'loading';
        emit();
        startWorker({});
        return;
      }
      if (resolve) resolve(data);
    }
  };
  worker.onerror = () => {
    workerState = 'error';
    lastError = 'The speech recogniser could not start in this browser.';
    emit();
  };
  worker.postMessage({ type: 'load', model: 'tiny', options });
};

export const loadRecogniser = () => {
  if (worker && workerState !== 'error') return;
  workerState = 'loading';
  lastError = '';
  emit();
  startWorker(gpuOptions());
};

export const onRecogniser = (listener) => {
  workerListeners.add(listener);
  listener({
    state: workerState, progress: lastProgress, error: lastError, engine,
  });
  return () => workerListeners.delete(listener);
};

export const transcribe = (audio) => new Promise((resolve) => {
  pendingId += 1;
  waiting.set(pendingId, resolve);
  // Copied, not transferred: the caller may keep the audio (to join it with
  // the next piece).
  worker.postMessage({ type: 'transcribe', id: pendingId, audio });
});

/*
  From the microphone's own rate (usually 48 or 44.1 kHz) down to 16 kHz,
  with a proper low-pass filter (windowed sinc), so no hiss or false sounds
  are added. Works on a stream: `push` takes each block as it comes and
  calls `out` with every 16 kHz sample.
*/
const HALF = 16; // filter taps on each side

export const createResampler = (inRate, out) => {
  const ratio = inRate / RATE;
  if (ratio === 1) return (input) => input.forEach((sample) => out(sample));
  // Cut a little below the new Nyquist frequency (8 kHz).
  const cutoff = Math.min(1, 1 / ratio) * 0.92;
  const width = HALF * Math.max(1, ratio);
  let buffer = new Float32Array(0);
  let t = 0; // position of the next output sample in `buffer`
  const weight = (d) => {
    if (Math.abs(d) >= width) return 0;
    const x = cutoff * d;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const hann = 0.5 + 0.5 * Math.cos((Math.PI * d) / width);
    return sinc * hann;
  };
  return (input) => {
    const joined = new Float32Array(buffer.length + input.length);
    joined.set(buffer);
    joined.set(input, buffer.length);
    buffer = joined;
    while (t + width < buffer.length) {
      const first = Math.max(0, Math.ceil(t - width));
      const last = Math.floor(t + width);
      let sum = 0;
      let total = 0;
      for (let k = first; k <= last; k += 1) {
        const w = weight(k - t);
        sum += buffer[k] * w;
        total += w;
      }
      out(total ? sum / total : 0);
      t += ratio;
    }
    const drop = Math.max(0, Math.floor(t - width));
    buffer = buffer.slice(drop);
    t -= drop;
  };
};

// What the microphone is doing, for the "What it heard" view.
export const micInfo = {
  rate: 0, state: '', level: 0, loudest: 0, noise: 0, pieces: 0, blocks: 0,
};

// Speech is told from the room's own background noise, not a fixed level:
// iPhones give a much quieter signal when voice processing is off.
const FLOOR = 0.0008; // the quietest level ever counted as speech
const TARGET = 0.08; // pieces are made this loud (RMS of the voiced part)
const MAX_GAIN = 40;
const loudnessShown = (level) => Math.min(1, Math.sqrt(level) * 4);

// The pieces of one listening session, in order. Call it straight from the
// tap on the button: iPhones only let sound start from a tap.
export const startListening = async ({ onPiece, onLevel }) => {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  // The phone's own rate: the most reliable, on iPhones too.
  const context = new AudioCtx();
  const resumed = context.resume().catch(() => {});
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // Noise suppression would soften the long vowels of recitation (madd);
      // nothing plays meanwhile, so there is no echo to cancel either.
      audio: {
        echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1,
      },
    });
  } catch (error) {
    context.close().catch(() => {});
    throw error;
  }
  await resumed;
  if (context.state !== 'running') await context.resume().catch(() => {});
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  micInfo.rate = context.sampleRate;
  micInfo.state = context.state;
  micInfo.pieces = 0;
  micInfo.blocks = 0;
  micInfo.loudest = 0;
  // A phone call or another app can pause the sound: start it again.
  const onState = () => {
    micInfo.state = context.state;
    if (context.state === 'suspended' || context.state === 'interrupted') {
      context.resume().catch(() => {});
    }
  };
  context.addEventListener('statechange', onState);

  let frame = [];
  let piece = []; // frames of 30 ms
  let loudness = []; // one value per frame of `piece`
  let preRoll = [];
  let speaking = false;
  let quiet = 0;
  let noise = 0.001;
  let recent = []; // levels of the last 3 seconds, for the log

  const finish = (upTo) => {
    const frames = piece.slice(0, upTo);
    const levels = loudness.slice(0, upTo);
    piece = piece.slice(upTo);
    loudness = loudness.slice(upTo);
    const threshold = Math.max(FLOOR, noise * 3);
    const voicedLevels = levels.filter((level) => level > threshold);
    if (voicedLevels.length * FRAME < RATE * 0.4) return;
    const audio = new Float32Array(frames.length * FRAME);
    frames.forEach((part, k) => audio.set(part, k * FRAME));
    // Quiet recordings are made louder, the same for the whole piece.
    const voicedRms = Math.sqrt(
      voicedLevels.reduce((sum, level) => sum + level * level, 0) / voicedLevels.length,
    );
    const gain = Math.min(MAX_GAIN, Math.max(1, TARGET / voicedRms));
    if (gain > 1.05) {
      for (let k = 0; k < audio.length; k += 1) {
        audio[k] = Math.max(-1, Math.min(1, audio[k] * gain));
      }
    }
    micInfo.pieces += 1;
    onPiece(audio);
  };

  const onFrame = (samples) => {
    let sum = 0;
    for (let k = 0; k < samples.length; k += 1) sum += samples[k] * samples[k];
    const level = Math.sqrt(sum / samples.length);
    // The noise floor follows quiet stretches slowly.
    if (!speaking) noise = noise * 0.98 + Math.min(level, 0.05) * 0.02;
    const loud = level > Math.max(FLOOR, noise * 3);
    recent.push(level);
    if (recent.length > 100) recent = recent.slice(-100);
    micInfo.level = level;
    micInfo.noise = noise;
    micInfo.loudest = Math.max(...recent);
    if (onLevel) onLevel(loudnessShown(level));
    if (!speaking) {
      preRoll.push(samples);
      if (preRoll.length > Math.round((PRE_ROLL * RATE) / FRAME)) preRoll.shift();
      if (loud) {
        speaking = true;
        quiet = 0;
        piece = [...preRoll];
        loudness = preRoll.map(() => 0);
        preRoll = [];
      }
      return;
    }
    piece.push(samples);
    loudness.push(level);
    quiet = loud ? 0 : quiet + 1;
    if (quiet * FRAME >= PAUSE * RATE) {
      finish(piece.length);
      speaking = false;
      piece = [];
      loudness = [];
    } else if (piece.length * FRAME >= LONGEST * RATE) {
      // A long stretch: cut at the quietest moment of the last 3 seconds.
      const lookBack = Math.round((3 * RATE) / FRAME);
      let cut = piece.length - 1;
      for (let k = piece.length - lookBack; k < piece.length; k += 1) {
        if (loudness[k] < loudness[cut]) cut = k;
      }
      finish(cut + 1);
    }
  };

  const push = (sample) => {
    frame.push(sample);
    if (frame.length === FRAME) {
      onFrame(Float32Array.from(frame));
      frame = [];
    }
  };
  const resample = createResampler(context.sampleRate, push);
  processor.onaudioprocess = (event) => {
    // A copy: the browser reuses the block.
    micInfo.blocks += 1;
    resample(Float32Array.from(event.inputBuffer.getChannelData(0)));
  };
  source.connect(processor);
  // Some browsers only run the processor while it is connected onwards.
  const mute = context.createGain();
  mute.gain.value = 0;
  processor.connect(mute);
  mute.connect(context.destination);

  return () => {
    if (speaking && piece.length) finish(piece.length);
    processor.disconnect();
    source.disconnect();
    mute.disconnect();
    context.removeEventListener('statechange', onState);
    stream.getTracks().forEach((track) => track.stop());
    context.close().catch(() => {});
  };
};
