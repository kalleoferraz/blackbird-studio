// A recording of a whole scene, heard by ElevenLabs, as speeches: "Import scene", from audio.

/** The same voice silent for this long starts a new cue (decided 2026-12-31). */
export const PAUSE_MS = 1500;
/** What a cue keeps of the silence around its words, so breaths and word ends are not cut; never more than half of it. */
const LEAD_MS = 150, TAIL_MS = 300;
/** A longer speech is divided: a cue's text has a limit. */
const TEXT_MAX = 15_000;
const MIN_MS = 100;

export interface HeardWord {
  text: string;
  startMs: number;
  endMs: number;
  /** The voice, by the name ElevenLabs gives it (`speaker_0`). */
  voice: string;
  /** What stands between two words: no speech of its own. */
  spacing?: boolean;
}

export interface Speech {
  who: string;
  text: string;
  /** The piece of the recording the cue plays. */
  offsetMs: number;
  lengthMs: number;
  /** The silence kept before the first word and after the last one. */
  leadMs: number;
  tailMs: number;
}

/**
 * The recording's speeches in time order. A new one begins when another person speaks, or after a pause. `whoOf` tells
 * who a voice is: two voices of one person (an actor heard as two) are joined.
 */
export function speechesOf(words: readonly HeardWord[], durationMs: number, whoOf: (voice: string) => string = (v) => v): Speech[] {
  const runs: { who: string; text: string; from: number; to: number }[] = [];
  let run: (typeof runs)[number] | null = null, lastVoice = '';
  for (const w of words) {
    if (w.spacing) { if (run) run.text += w.text; continue; }
    const who = whoOf(w.voice);
    if (!run || run.who !== who || w.startMs - run.to >= PAUSE_MS || run.text.length + w.text.length > TEXT_MAX) {
      run = { who, text: '', from: w.startMs, to: w.endMs };
      runs.push(run);
    } else if (lastVoice !== w.voice) run.text += ' '; // two voices of one person: nothing may stand between them
    lastVoice = w.voice;
    run.text += w.text;
    run.to = Math.max(run.to, w.endMs);
  }
  runs.sort((a, b) => a.from - b.from);

  const out: Speech[] = [];
  let heardTo = 0; // where everything before this speech ends
  const lastOf = new Map<string, number>();
  for (const [i, r] of runs.entries()) {
    const text = r.text.replace(/\s+/g, ' ').trim();
    const next = runs[i + 1]?.from ?? durationMs + 2 * TAIL_MS;
    const lead = i ? Math.min(LEAD_MS, Math.max(0, Math.floor((r.from - heardTo) / 2))) : LEAD_MS;
    const tail = Math.min(TAIL_MS, Math.max(0, Math.floor((next - r.to) / 2)));
    heardTo = Math.max(heardTo, r.to);
    if (!text) continue;
    // One person's cues share a lane, where they may not overlap.
    const from = Math.max(0, r.from - lead, lastOf.get(r.who) ?? 0);
    const to = Math.min(durationMs, Math.max(r.to + tail, from + MIN_MS));
    if (to - from < MIN_MS) continue;
    lastOf.set(r.who, to);
    out.push({ who: r.who, text, offsetMs: from, lengthMs: to - from, leadMs: Math.max(0, r.from - from), tailMs: Math.max(0, to - r.to) });
  }
  return out;
}

export interface HeardVoice { voice: string; speeches: number; totalMs: number; /** Its longest speech, to hear who it is. */ sample: { text: string; offsetMs: number; lengthMs: number } }

/** The voices in the order they first speak. */
export function voicesOf(words: readonly HeardWord[], durationMs: number): HeardVoice[] {
  const out = new Map<string, HeardVoice>();
  for (const s of speechesOf(words, durationMs)) {
    const sample = { text: s.text.slice(0, 200), offsetMs: s.offsetMs, lengthMs: s.lengthMs };
    const v = out.get(s.who);
    if (!v) { out.set(s.who, { voice: s.who, speeches: 1, totalMs: s.lengthMs, sample }); continue; }
    v.speeches++; v.totalMs += s.lengthMs;
    if (s.lengthMs > v.sample.lengthMs) v.sample = sample;
  }
  return [...out.values()];
}
