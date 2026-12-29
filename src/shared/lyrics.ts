/**
 * Lyrics under their song (2026-12-29). A lane with lyrics has two rows: its music, and the lyrics below. Cues of one row
 * do not overlap; the rows do not matter to each other. Lyrics belong to the music cue of their lane under which they
 * begin (or at whose end they begin): they move with it, and their timing moves nothing but other lyrics.
 */
export interface SongCue { id: string; laneId: string; type?: string; lyrics?: boolean; startMs: number; lengthMs: number }

/** Whether two cues share a row of a lane, where cues do not overlap. */
export const sameRow = (a: { laneId: string; lyrics?: boolean }, b: { laneId: string; lyrics?: boolean }): boolean => a.laneId === b.laneId && !!a.lyrics === !!b.lyrics;
export const isSong = (c: SongCue): boolean => c.type === 'music' && !c.lyrics;

/** Of each cue with lyrics that has a song: the song's id. */
export function songsOf(cues: readonly SongCue[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of cues) {
    if (!l.lyrics) continue;
    let song: SongCue | undefined;
    for (const m of cues) if (isSong(m) && m.laneId === l.laneId && m.startMs <= l.startMs && l.startMs <= m.startMs + m.lengthMs && (!song || m.startMs > song.startMs)) song = m;
    if (song) out.set(l.id, song.id);
  }
  return out;
}

/** The lyrics that go along when these cues move: id to how far. A cue that moves by itself is not among them. */
export function lyricsAlong(cues: readonly SongCue[], moved: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [l, song] of songsOf(cues)) { const by = moved.get(song); if (by && !moved.has(l)) out.set(l, by); }
  return out;
}

/**
 * Where lyrics written after a cue go, in script order: right under a song's start, or after the lyrics or the speech
 * under it that they follow. Null when there is no song there: they are then placed like any other cue.
 */
export function lyricsSpot<C extends SongCue>(cues: readonly C[], after: C | undefined): { song: C; startMs: number } | null {
  if (!after) return null;
  const songId = after.lyrics ? songsOf(cues).get(after.id) : undefined;
  const song = isSong(after) ? after : after.lyrics ? cues.find((c) => c.id === songId)
    : cues.filter((m) => isSong(m) && m.startMs <= after.startMs && after.startMs < m.startMs + m.lengthMs).at(-1);
  if (!song) return null;
  const startMs = after === song ? song.startMs : after.startMs + after.lengthMs;
  return startMs <= song.startMs + song.lengthMs ? { song, startMs } : null;
}
