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

const emit = () => workerListeners.forEach((listener) => listener({
  state: workerState, progress: lastProgress, error: lastError,
}));

// Some phones have no WebGPU, or it fails: then everything runs on the CPU.
const gpuOptions = () => (typeof navigator !== 'undefined' && navigator.gpu
  ? {
    device: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' },
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
  }
  : {});

const startWorker = (options) => {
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
  listener({ state: workerState, progress: lastProgress, error: lastError });
  return () => workerListeners.delete(listener);
};

export const transcribe = (audio) => new Promise((resolve) => {
  pendingId += 1;
  waiting.set(pendingId, resolve);
  // Copied, not transferred: the caller may keep the audio (to join it with
  // the next piece).
  worker.postMessage({ type: 'transcribe', id: pendingId, audio });
});

// The pieces of one listening session, in order.
export const startListening = async ({ onPiece, onLevel }) => {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Noise suppression would soften the long vowels of recitation (madd);
    // nothing plays meanwhile, so there is no echo to cancel either.
    audio: {
      echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1,
    },
  });
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  // Recording straight at 16 kHz lets the browser resample properly; where
  // that is not possible, the sound is averaged down below.
  let context;
  let source;
  try {
    context = new AudioCtx({ sampleRate: RATE });
    source = context.createMediaStreamSource(stream);
  } catch (error) {
    if (context) context.close().catch(() => {});
    context = new AudioCtx();
    source = context.createMediaStreamSource(stream);
  }
  if (context.state === 'suspended') await context.resume();
  const processor = context.createScriptProcessor(4096, 1, 1);
  const ratio = context.sampleRate / RATE;

  let carry = 0; // position in the input for the next output sample
  let frame = [];
  let piece = []; // frames of 30 ms
  let loudness = []; // one value per frame of `piece`
  let preRoll = [];
  let speaking = false;
  let quiet = 0;
  let noise = 0.004;

  const finish = (upTo) => {
    const frames = piece.slice(0, upTo);
    const levels = loudness.slice(0, upTo);
    piece = piece.slice(upTo);
    loudness = loudness.slice(upTo);
    const voiced = levels.filter((level) => level > noise * 3).length;
    if (voiced * FRAME < RATE * 0.4) return;
    const audio = new Float32Array(frames.length * FRAME);
    frames.forEach((part, k) => audio.set(part, k * FRAME));
    onPiece(audio);
  };

  const onFrame = (samples) => {
    let sum = 0;
    for (let k = 0; k < samples.length; k += 1) sum += samples[k] * samples[k];
    const level = Math.sqrt(sum / samples.length);
    // The noise floor follows quiet stretches slowly.
    if (!speaking) noise = noise * 0.98 + Math.min(level, 0.05) * 0.02;
    const loud = level > Math.max(0.008, noise * 3);
    if (onLevel) onLevel(Math.min(1, level * 12));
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

  let sum = 0;
  let count = 0;
  const push = (sample) => {
    frame.push(sample);
    if (frame.length === FRAME) {
      onFrame(Float32Array.from(frame));
      frame = [];
    }
  };
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    if (ratio === 1) {
      input.forEach(push);
      return;
    }
    // Down to 16 kHz: each output sample is the average of the input samples
    // it stands for (a simple low-pass filter, so no added hiss).
    for (let k = 0; k < input.length; k += 1) {
      sum += input[k];
      count += 1;
      carry += 1;
      if (carry >= ratio) {
        carry -= ratio;
        push(sum / count);
        sum = 0;
        count = 0;
      }
    }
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
    stream.getTracks().forEach((track) => track.stop());
    context.close().catch(() => {});
  };
};
