// The script as Markdown: one standard for the snapshot's chapter files and the exports (Bible, section 6).

/** A name usable as a file or folder name: no characters a file system refuses, at most 80 characters. */
export function safeFileName(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).trim();
  return clean || 'Untitled';
}

export interface MdCue {
  id: string; type: string; lyrics?: boolean; startMs: number; text: string | null | undefined; characterId: string | null | undefined;
  /** The cue's references, shown as `(REFKEY)` after its text, a link where `href` is given (2026-12-04). */
  refs?: readonly { key: string; href?: string | null }[];
}

/** ` (KEY)` per reference, each a Markdown link when it has a target. */
const refSuffix = (refs: MdCue['refs']) => (refs ?? []).map((r) => ` (${r.href ? `[${r.key}](${r.href})` : r.key})`).join('');

/** Each line of a song stays a line in Markdown (two spaces at its end). */
const keptLines = (text: string) => text.split(/\r?\n/).map((l, i, all) => l.trimEnd() + (l.trim() && all[i + 1]?.trim() ? '  ' : '')).join('\n');

/**
 * A scene's lines: its label as a heading of the given level (none without a label), then its cues in time order, each after an empty line. Sound effects and
 * music in brackets on one line; lyrics in brackets too, each line kept; the narrator's text stands alone; any other character is named, with a colon and an
 * em dash. `speaker` gives the name to show (none for the narrator).
 */
export function sceneMarkdownLines(label: string | null | undefined, level: number, cues: readonly MdCue[], speaker: (characterId: string) => string | undefined): string[] {
  const out: string[] = [];
  if (label) out.push('', `${'#'.repeat(level)} ${label}`);
  for (const q of [...cues].sort((a, b) => a.startMs - b.startMs || Number(!!a.lyrics) - Number(!!b.lyrics) || a.id.localeCompare(b.id))) {
    const text = String(q.text ?? '').trim();
    if (!text) continue;
    const refs = refSuffix(q.refs);
    if (q.type === 'sfx') out.push('', `[SFX: ${text.replace(/\s*\n\s*/g, ' ')}]${refs}`);
    else if (q.type === 'music' && q.lyrics) out.push('', `[LYRICS:  \n${keptLines(text)}]${refs}`);
    else if (q.type === 'music') out.push('', `[MUSIC: ${text.replace(/\s*\n\s*/g, ' ')}]${refs}`);
    else {
      const name = q.characterId ? speaker(q.characterId) : undefined;
      out.push('', (name ? `**${name}:** — ${text}` : text) + refs);
    }
  }
  return out;
}

export interface MdSegment { title: string; scenes: readonly { label: string | null | undefined; cues: readonly MdCue[] }[] }

/** A chapter's lines: its heading at the given level, then its segments one level below and their scenes two below, with a rule between scenes. */
export function chapterMarkdownLines(index: string, title: string, segments: readonly MdSegment[], level: number, speaker: (characterId: string) => string | undefined): string[] {
  const h = (n: number) => '#'.repeat(n);
  const out: string[] = [`${h(level)} ${index} · ${title}`];
  for (const s of segments) {
    out.push('', `${h(level + 1)} ${s.title}`);
    s.scenes.forEach((sc, i) => {
      if (i > 0) out.push('', '---');
      out.push(...sceneMarkdownLines(sc.label, level + 2, sc.cues, speaker));
    });
  }
  return out;
}
