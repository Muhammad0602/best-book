/*
  Speech recognition for the "Recite" check, off the main thread.

  The model is Tarteel's Whisper model trained on Quran recitation
  (tarteel-ai/whisper-*-ar-quran, Apache-2.0), in an ONNX conversion that
  Transformers.js can run in the browser. Everything happens on the device:
  the recitation is never sent anywhere. The files are downloaded once and
  then kept by the browser (Cache Storage "transformers-cache").

  Messages in:  { type: 'load', model }  { type: 'transcribe', id, audio }
  Messages out: { type: 'progress', loaded, total }  { type: 'ready' }
                { type: 'result', id, text, ms }  { type: 'error', message }
*/

import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

// Pinned revisions, so a change upstream cannot change the app.
const MODELS = {
  tiny: {
    id: 'Sharjeelbaig/whisper-tiny-ar-quran-onnx',
    revision: 'cd93bdec117adc2f84d6c4ab91c10164a2e9bee9',
  },
  base: {
    id: 'yaltaieh/whisper-base-ar-quran-onnx',
    revision: '05cf8f9453239feecbe4fa1682a33a9626a06794',
  },
};

env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber = null;
let loading = null;

const load = (name, options = {}) => {
  if (loading) return loading;
  const model = MODELS[name] || MODELS.tiny;
  const files = new Map();
  loading = pipeline('automatic-speech-recognition', model.id, {
    revision: model.revision,
    dtype: options.dtype || 'q8',
    device: options.device || 'wasm',
    progress_callback: (event) => {
      if (event.status !== 'progress' && event.status !== 'done') return;
      if (!event.file || !event.total) return;
      files.set(event.file, { loaded: event.loaded || event.total, total: event.total });
      let loaded = 0;
      let total = 0;
      files.forEach((file) => {
        loaded += file.loaded;
        total += file.total;
      });
      self.postMessage({ type: 'progress', loaded, total });
    },
  }).then((result) => {
    transcriber = result;
    self.postMessage({ type: 'ready' });
    return result;
  }).catch((error) => {
    loading = null;
    self.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) });
    throw error;
  });
  return loading;
};

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    load(data.model, data.options).catch(() => {});
    return;
  }
  if (data.type === 'transcribe') {
    try {
      const run = transcriber || await load(data.model);
      const started = performance.now();
      const output = await run(data.audio, { language: 'ar', task: 'transcribe' });
      self.postMessage({
        type: 'result',
        id: data.id,
        text: (output && output.text) || '',
        ms: Math.round(performance.now() - started),
      });
    } catch (error) {
      self.postMessage({
        type: 'result',
        id: data.id,
        text: '',
        error: String(error && error.message ? error.message : error),
      });
    }
  }
};
