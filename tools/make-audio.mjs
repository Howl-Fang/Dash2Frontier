// Deterministic offline audio generator for the two sound files the project
// ships with:
//
//   public/audio/frontier-theme.wav  — 8 s seamless loop, low industrial pulse
//   public/audio/gate-breach.wav     — 1.9 s victory stinger
//
// Both are plain 16-bit mono PCM WAVs, so they play through a bare <audio>
// element in every browser. Run `npm run audio` to regenerate them; the output
// is fully deterministic (seeded noise), so the files in the repo can be
// reproduced byte-for-byte.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'audio');
const SAMPLE_RATE = 22_050;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Small deterministic PRNG so regenerated files are identical. */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = mulberry32(0x5eed_1017);

function writeWav(filePath, samples) {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const value = clamp(samples[i], -1, 1);
    buffer.writeInt16LE(Math.round(value * 32_767), 44 + i * 2);
  }
  writeFileSync(filePath, buffer);
  return buffer.length;
}

const midiToFreq = (note) => 440 * 2 ** ((note - 69) / 12);

/** One-pole low-pass, used to keep the synth dull and warm rather than harsh. */
function lowpass(samples, cutoffHz) {
  const alpha = 1 - Math.exp((-2 * Math.PI * cutoffHz) / SAMPLE_RATE);
  let previous = 0;
  for (let i = 0; i < samples.length; i += 1) {
    previous += alpha * (samples[i] - previous);
    samples[i] = previous;
  }
  return samples;
}

const noteName = (name) => {
  const table = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const match = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!match) throw new Error(`bad note ${name}`);
  const [, letter, sharp, octave] = match;
  return midiToFreq(12 * (Number(octave) + 1) + table[letter] + (sharp ? 1 : 0));
};

const addSine = (buffer, start, duration, freq, amplitude, { attack = 0.005, release = 0.12, detune = 0 } = {}) => {
  const first = Math.max(0, Math.round(start * SAMPLE_RATE));
  const last = Math.min(buffer.length, Math.round((start + duration) * SAMPLE_RATE));
  const attackSamples = Math.max(1, Math.round(attack * SAMPLE_RATE));
  const releaseSamples = Math.max(1, Math.round(release * SAMPLE_RATE));
  for (let i = first; i < last; i += 1) {
    const t = (i - first) / SAMPLE_RATE;
    const remaining = (last - i) / SAMPLE_RATE;
    const attackGain = Math.min(1, (i - first) / attackSamples);
    const releaseGain = Math.min(1, (last - i) / releaseSamples);
    const envelope = attackGain * releaseGain * Math.exp(-t * 1.1);
    const phase = 2 * Math.PI * freq * t;
    const tone = Math.sin(phase) + 0.35 * Math.sin(phase * 2 + 0.3) + (detune ? Math.sin(phase * 1.004) * 0.5 : 0);
    buffer[i] += tone * amplitude * envelope * (remaining > 0 ? 1 : 0);
  }
};

const addNoise = (
  buffer,
  start,
  duration,
  amplitude,
  { decay = 22, bright = false, attack = 0.003 } = {},
) => {
  const first = Math.max(0, Math.round(start * SAMPLE_RATE));
  const last = Math.min(buffer.length, Math.round((start + duration) * SAMPLE_RATE));
  const attackSamples = Math.max(1, Math.round(attack * SAMPLE_RATE));
  let previous = 0;
  for (let i = first; i < last; i += 1) {
    const t = (i - first) / SAMPLE_RATE;
    const white = random() * 2 - 1;
    const shaped = bright ? white - previous * 0.9 : white * 0.6 + previous * 0.4;
    previous = white;
    // A short attack keeps a sample that starts at t = 0 from clicking.
    const open = Math.min(1, (i - first) / attackSamples);
    buffer[i] += shaped * amplitude * Math.exp(-t * decay) * open;
  }
};

const addKick = (buffer, start, amplitude = 0.5) => {
  const first = Math.max(0, Math.round(start * SAMPLE_RATE));
  const last = Math.min(buffer.length, Math.round((start + 0.42) * SAMPLE_RATE));
  let phase = 0;
  for (let i = first; i < last; i += 1) {
    const t = (i - first) / SAMPLE_RATE;
    const freq = 46 + 86 * Math.exp(-t * 26);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const envelope = Math.exp(-t * 7.5) * Math.min(1, t * 400);
    buffer[i] += Math.sin(phase) * amplitude * envelope;
    buffer[i] += Math.sin(phase * 0.5) * amplitude * 0.25 * envelope;
  }
};

const addSnare = (buffer, start, amplitude = 0.16) => {
  addNoise(buffer, start, 0.18, amplitude, { decay: 24, bright: true });
  addSine(buffer, start, 0.12, 185, amplitude * 0.5, { attack: 0.002, release: 0.05 });
};

/* ── Theme: 120 BPM, four bars, A minor ─────────────────────────────── */

function buildTheme() {
  const bpm = 120;
  const beat = 60 / bpm; // 0.5 s
  const bar = beat * 4; // 2 s
  const bars = 4;
  const loopSeconds = bar * bars; // 8 s
  const tailSeconds = 0.9;

  const total = Math.round((loopSeconds + tailSeconds) * SAMPLE_RATE);
  const buffer = new Float32Array(total);

  // Four-bar progression: Am – Am – F – G, played low and slow.
  const chords = [
    { root: 'A1', notes: ['A3', 'C4', 'E4'] },
    { root: 'A1', notes: ['A3', 'C4', 'E4'] },
    { root: 'F1', notes: ['F3', 'A3', 'C4'] },
    { root: 'G1', notes: ['G3', 'B3', 'D4'] },
  ];

  for (let barIndex = 0; barIndex < bars; barIndex += 1) {
    const barStart = barIndex * bar;
    const chord = chords[barIndex];

    // Pad: soft, slowly swelling chord that carries the loop.
    for (const note of chord.notes) {
      addSine(buffer, barStart, bar, noteName(note), 0.05, {
        attack: 0.35,
        release: 0.5,
        detune: 1,
      });
    }

    // Bass: eight eighth-notes per bar on the chord root, with an accent on
    // beats 1 and 3 so the loop has a pulse without a drum-machine feel.
    for (let step = 0; step < 8; step += 1) {
      const accent = step % 4 === 0 ? 1 : step % 2 === 0 ? 0.72 : 0.5;
      addSine(buffer, barStart + step * (beat / 2), beat * 0.42, noteName(chord.root), 0.17 * accent, {
        attack: 0.008,
        release: 0.1,
      });
      addSine(buffer, barStart + step * (beat / 2), beat * 0.34, noteName(chord.root) * 2, 0.045 * accent, {
        attack: 0.006,
        release: 0.08,
      });
    }

    // Kick on 1 and 3, snare on 2 and 4, hats on every eighth.
    addKick(buffer, barStart, 0.55);
    addKick(buffer, barStart + beat * 2, 0.45);
    addSnare(buffer, barStart + beat, 0.14);
    addSnare(buffer, barStart + beat * 3, 0.17);
    for (let step = 0; step < 8; step += 1) {
      addNoise(buffer, barStart + step * (beat / 2), 0.045, step % 2 === 0 ? 0.04 : 0.024, {
        decay: 55,
        bright: true,
      });
    }

    // A single metallic pick on the "and" of 4 keeps the bar from feeling flat.
    addSine(buffer, barStart + beat * 3.5, 0.3, noteName(chord.notes[2]) * 4, 0.03, {
      attack: 0.004,
      release: 0.22,
    });
  }

  // Fold the ringing tail back onto the start so the loop is seamless.
  const loopSamples = Math.round(loopSeconds * SAMPLE_RATE);
  const tailSamples = total - loopSamples;
  for (let i = 0; i < tailSamples; i += 1) buffer[i] += buffer[loopSamples + i];

  const loop = lowpass(buffer.slice(0, loopSamples), 5_600);
  let peak = 0;
  for (const value of loop) peak = Math.max(peak, Math.abs(value));
  const gain = peak > 0 ? 0.72 / peak : 1;
  for (let i = 0; i < loop.length; i += 1) loop[i] *= gain;

  // 3 ms raised edges: the loop point is now guaranteed click-free even though
  // the folded-in tail leaves a non-zero value on the first sample.
  const edge = Math.round(0.003 * SAMPLE_RATE);
  for (let i = 0; i < edge; i += 1) {
    const ramp = i / edge;
    loop[i] *= ramp;
    loop[loop.length - 1 - i] *= ramp;
  }
  return loop;
}

/* ── Stinger: the gate breaches ─────────────────────────────────────── */

function buildStinger() {
  const seconds = 1.9;
  const buffer = new Float32Array(Math.round(seconds * SAMPLE_RATE));

  // Low impact.
  addKick(buffer, 0, 0.85);
  addSine(buffer, 0, 0.7, 55, 0.4, { attack: 0.004, release: 0.45 });

  // Rising arpeggio that lands on a long A.
  const notes = ['A4', 'C5', 'E5', 'A5'];
  notes.forEach((note, index) => {
    addSine(buffer, 0.06 + index * 0.12, index === notes.length - 1 ? 1.1 : 0.34, noteName(note), 0.2, {
      attack: 0.004,
      release: index === notes.length - 1 ? 0.7 : 0.16,
    });
    addSine(
      buffer,
      0.06 + index * 0.12,
      index === notes.length - 1 ? 1.0 : 0.28,
      noteName(note) * 2,
      0.07,
      { attack: 0.003, release: 0.2 },
    );
  });

  // A short hiss that rises with the arpeggio, like a drill breaking through.
  addNoise(buffer, 0.02, 0.55, 0.18, { decay: 6, bright: true });

  // Final shimmer.
  addSine(buffer, 0.62, 1.1, noteName('A6'), 0.05, { attack: 0.12, release: 0.8 });

  // Tail fade so the file never clips on the last sample.
  const fade = Math.round(0.25 * SAMPLE_RATE);
  for (let i = 0; i < fade; i += 1) {
    buffer[buffer.length - fade + i] *= 1 - i / fade;
  }

  const shaped = lowpass(buffer, 9_000);
  let peak = 0;
  for (const value of shaped) peak = Math.max(peak, Math.abs(value));
  const gain = peak > 0 ? 0.82 / peak : 1;
  for (let i = 0; i < shaped.length; i += 1) shaped[i] *= gain;
  return shaped;
}

mkdirSync(OUT_DIR, { recursive: true });

const theme = buildTheme();
const themeBytes = writeWav(path.join(OUT_DIR, 'frontier-theme.wav'), theme);
const stinger = buildStinger();
const stingerBytes = writeWav(path.join(OUT_DIR, 'gate-breach.wav'), stinger);

console.log(`frontier-theme.wav  ${(themeBytes / 1024).toFixed(0)} KB  ${(theme.length / SAMPLE_RATE).toFixed(2)} s`);
console.log(`gate-breach.wav     ${(stingerBytes / 1024).toFixed(0)} KB  ${(stinger.length / SAMPLE_RATE).toFixed(2)} s`);
