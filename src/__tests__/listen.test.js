import { createResampler } from '../lib/listen';

// Loudness of a stretch of samples (root mean square).
const rms = (samples) => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);

const resample = (rate, frequency) => {
  const out = [];
  const push = createResampler(rate, (sample) => out.push(sample));
  const input = Float32Array.from(
    { length: rate },
    (_, k) => Math.sin((2 * Math.PI * frequency * k) / rate),
  );
  // In blocks, as the microphone gives them.
  for (let at = 0; at < input.length; at += 4096) push(input.slice(at, at + 4096));
  return out;
};

describe('microphone sound down to 16 kHz', () => {
  [48000, 44100].forEach((rate) => {
    it(`keeps speech and drops what 16 kHz cannot hold (${rate} Hz)`, () => {
      const voice = resample(rate, 1000);
      expect(Math.abs(voice.length - 16000)).toBeLessThan(80);
      expect(rms(voice.slice(200, -200))).toBeGreaterThan(0.65);
      // A sound above 8 kHz would come back as a false lower sound.
      const high = resample(rate, 11000);
      expect(rms(high.slice(200, -200))).toBeLessThan(0.05);
    });
  });
});
