import express from "express";
import cors from "cors";
import MidiPkg from "@tonejs/midi";
const { Midi } = MidiPkg;
import { midiToWav } from "./wav.js";

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(cors());

// Simple health
app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

// Convert JamBoard JSON -> MIDI buffer
app.post("/api/convert", async (req, res) => {
  try {
    const { format = "wav" } = req.query;
    const jam = req.body || {};

    // Basic validation
    if (!jam || !Array.isArray(jam.clips) || !jam.recordingsById) {
      return res
        .status(400)
        .json({ error: "Invalid payload: expected {clips, recordingsById}" });
    }

    // Build MIDI
    const midi = new Midi();
    // Use provided tempo or default
    const bpm = Number.isFinite(jam.bpm) ? jam.bpm : 120;
    midi.header.setTempo(bpm);

    // Keep a track per clip for now
    for (const clip of jam.clips) {
      const rec = jam.recordingsById[clip.recordingId];
      if (!rec || !Array.isArray(rec.notes)) continue;
      const t = midi.addTrack();
      // Map instrument to GM program; drums use channel 10
      const isDrums = rec.instrument === "drums";
      if (isDrums) {
        t.channel = 9; // channel 10 (0-indexed)
      } else {
        t.instrument.number = gmProgramForInstrument(rec.instrument);
      }
      const clipOffsetSec = clip.startTimeSec || 0;
      const ppq = midi.header.ppq || 480;
      // Prevent exact same-time duplicates for same drum causing synth ignore; nudge by 1 tick
      const sameTimeCount = new Map(); // key: `${midi}-${ticks}` -> count
      for (const n of rec.notes) {
        const baseStart = (n.timestamp || 0) / 1000 + clipOffsetSec;
        const durSec = isDrums ? 0.05 : secondsFromDuration(n.duration, bpm);
        const velocity =
          typeof n.velocity === "number"
            ? Math.max(0, Math.min(1, n.velocity))
            : 0.9;
        const midiNum = isDrums
          ? gmDrumForEvent(n)
          : noteToMidiNumber(n.note, false);
        let startSec = baseStart;
        if (isDrums) {
          const baseTicks = Math.round((baseStart * bpm * ppq) / 60);
          const key = `${midiNum}-${baseTicks}`;
          const count = (sameTimeCount.get(key) || 0) + 1;
          sameTimeCount.set(key, count);
          // nudge by 1 tick per duplicate occurrence
          const startTicks = baseTicks + (count - 1);
          const durationTicks = Math.max(
            1,
            Math.round((durSec * bpm * ppq) / 60)
          );
          t.addNote({
            midi: midiNum,
            ticks: startTicks,
            durationTicks,
            velocity,
          });
          continue;
        }
        const startTicks = Math.round((startSec * bpm * ppq) / 60);
        const durationTicks = Math.max(
          1,
          Math.round((durSec * bpm * ppq) / 60)
        );
        t.addNote({
          midi: midiNum,
          ticks: startTicks,
          durationTicks,
          velocity,
        });
      }
    }

    const midiBytes = Buffer.from(midi.toArray());

    if (
      String(format).toLowerCase() === "midi" ||
      String(format).toLowerCase() === "mid"
    ) {
      res.setHeader("Content-Type", "audio/midi");
      res.setHeader("Content-Disposition", 'attachment; filename="jam.mid"');
      return res.send(midiBytes);
    }

    // WAV rendering
    const wavBuffer = await midiToWav(midiBytes);
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Content-Disposition", 'attachment; filename="jam.wav"');
    return res.send(wavBuffer);
  } catch (err) {
    console.error("/api/convert error", err);
    res.status(500).json({ error: "Conversion failed" });
  }
});

// Helper: crude note name -> midi, allow drums mapping by keeping pitch stable
function noteToMidiNumber(note, isDrums) {
  // Channel 10 drums typically ignore pitch mapping; use a safe default for kick if unknown
  if (!note) return isDrums ? 36 : 60; // C1 for kick, C4 for pitched default
  try {
    // Quick parse like C4 -> 60
    const m = note.match(/^([A-Ga-g])(#|b)?(\d+)$/);
    if (!m) return isDrums ? 36 : 60;
    const name = m[1].toUpperCase();
    const acc = m[2] || "";
    const oct = parseInt(m[3], 10);
    const semitoneBase =
      { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[name] ?? 0;
    const accidental = acc === "#" ? 1 : acc === "b" ? -1 : 0;
    return 12 * (oct + 1) + semitoneBase + accidental; // MIDI note numbers
  } catch {
    return isDrums ? 36 : 60;
  }
}

// Convert Tone-like duration strings ("8n", "4n", "16n") to seconds at given BPM.
// Falls back to a small minimum to avoid zero-length notes being dropped by renderers.
function secondsFromDuration(dur, bpm) {
  const minSec = 0.03; // 30ms safety
  if (typeof dur === "number" && Number.isFinite(dur))
    return Math.max(minSec, dur);
  const beatSec = 60 / (bpm || 120);
  if (typeof dur === "string") {
    // Basic support: 1n, 2n, 4n, 8n, 16n, 32n
    const m = dur.match(/^(\d+)n$/);
    if (m) {
      const denom = parseInt(m[1], 10);
      if (denom > 0) return Math.max(minSec, (4 / denom) * beatSec);
    }
  }
  // default to eighth note
  return Math.max(minSec, (4 / 8) * beatSec);
}

// Rough GM mapping for our instruments
function gmProgramForInstrument(name) {
  switch (name) {
    case "piano":
      return 0; // Acoustic Grand
    case "guitar":
      return 24; // Nylon Guitar
    case "bass":
      return 32; // Acoustic Bass
    case "violin":
      return 40; // Violin
    default:
      return 0;
  }
}

// Map our drum UI columns to GM percussion keys on channel 10
// Base columns order in FE for drums: [kick, snare, hihat-closed, hihat-open, tom-low, tom-mid, tom-high]
// FE then uses extra keys for crash (D2) and ride (C2)
function gmDrumForEvent(n) {
  // Prefer explicit pseudo-note mapping from FE (DRUM_NOTE_TO_FILE)
  const map = {
    C1: 36, // kick
    D1: 38, // snare
    E1: 42, // hihat closed
    F1: 46, // hihat open
    G1: 45, // low tom
    A1: 47, // mid tom
    B1: 50, // high tom
    C2: 51, // ride
    D2: 49, // crash
  };
  const key = typeof n.note === "string" ? n.note.toUpperCase() : "";
  if (map[key] !== undefined) return map[key];
  // Fallback to row/index heuristic if note missing
  const col = Math.min(n.i ?? 0, 6);
  const extras = (n.i ?? 0) - 6;
  const base = [36, 38, 42, 46, 45, 47, 50];
  let gm = base[col] ?? 36;
  if (extras > 0) {
    if (n.row === "mid") gm = 49;
    if (n.row === "top") gm = 51;
  }
  return gm;
}

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`[typejam-backend] listening on :${port}`);
});
