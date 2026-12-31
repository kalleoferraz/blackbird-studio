// Reading a scene's text export back (script-markdown.ts writes it): "Import scene", from text.

export interface TextCue {
  type: 'speech' | 'sfx' | 'music';
  lyrics: boolean;
  /** Who speaks, as written in the file; null is the Narrator (and any cue that is not speech). */
  speaker: string | null;
  text: string;
  /** Keys of the project's references written after the text. */
  refs: string[];
}
export interface TextScene {
  /** Null when the file has none, or only the number a new scene gets by itself. */
  title: string | null;
  cues: TextCue[];
  /** The named speakers, once each, in the order they first speak. */
  speakers: string[];
  /** The file holds more than one scene (a chapter file of a snapshot, say). */
  several: boolean;
}

/** A name for comparing: without case, accents, spaces and signs ("São-João" and "sao joao" are the same). */
export function foldName(name: string): string {
  const plain = name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ł/g, 'l').replace(/ı/g, 'i');
  return plain.replace(/[^\p{L}\p{N}]+/gu, '') || plain.trim();
}

/** The character a name in the file means: the only one with that name. None, or several alike, are for the author to choose. */
export function characterNamed<T extends { name: string }>(name: string, characters: readonly T[]): T | null {
  const alike = characters.filter((c) => foldName(c.name) === foldName(name));
  if (alike.length < 2) return alike[0] ?? null;
  const same = alike.filter((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
  return same.length === 1 ? same[0]! : null;
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*$/;
const RULE = /^-{5,}\s*$/;
const SPEAKER = /^\*\*([^*\n]+?)(?::\*\*|\*\*:)[ \t]*(?:[—–-][ \t]*)?([\s\S]*)$/;

/** Takes ` (KEY)` and ` ([KEY](address))` off the end of a text, as long as the keys are the project's. */
function takeRefs(text: string, isKey: (key: string) => boolean): { text: string; refs: string[] } {
  const refs: string[] = [];
  for (let rest = text; ;) {
    const m = /^([\s\S]*?)\s*\((?:\[([^\]]+)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)|([^()[\]]+))\)$/.exec(rest);
    const key = (m?.[2] ?? m?.[3])?.trim();
    if (!m || !key || !isKey(key)) return { text: rest, refs };
    if (!refs.includes(key)) refs.unshift(key);
    rest = m[1]!;
  }
}

/** `isKey` tells whether a word in brackets after a text is the key of one of the project's references. */
export function parseSceneMarkdown(markdown: string, isKey: (key: string) => boolean = () => false): TextScene {
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  // The header of an export ends with a rule; a file without one is read from its start.
  const rule = lines.slice(0, 12).findIndex((l) => RULE.test(l));
  const body = lines.slice(rule + 1);
  const headings = body.filter((l) => HEADING.test(l)).length;
  let title: string | null = null;
  const first = body.findIndex((l) => l.trim());
  const heading = first >= 0 ? HEADING.exec(body[first]!) : null;
  if (heading) { title = heading[1]!; body.splice(0, first + 1); }

  const blocks: string[] = [];
  let block: string[] = [], inLyrics = false;
  const close = () => { if (block.length) blocks.push(block.join('\n')); block = []; inLyrics = false; };
  for (const raw of body) {
    const line = raw.trimEnd();
    if (!block.length && /^\[LYRICS:/i.test(line)) inLyrics = true;
    if (!line && !inLyrics) { close(); continue; }
    block.push(line);
    // Lyrics keep their empty lines: they end at the closing bracket (references may follow it).
    if (inLyrics && /\]$|\](?:\s\(.*\))+$/.test(line)) close();
  }
  close();

  const cues: TextCue[] = [], speakers: string[] = [];
  const add = (type: TextCue['type'], lyrics: boolean, speaker: string | null, text: string, refs: string[]) => { if (text.trim()) cues.push({ type, lyrics, speaker, text: text.trim(), refs }); };
  for (const whole of blocks) {
    const { text, refs } = takeRefs(whole, isKey);
    const sound = /^\[(SFX|MUSIC|LYRICS):([\s\S]*)\]$/i.exec(text) ?? /^\[(SFX|MUSIC|LYRICS):([^\]]*)\]([\s\S]*)$/i.exec(text);
    if (sound) {
      const kind = sound[1]!.toUpperCase();
      add(kind === 'SFX' ? 'sfx' : 'music', kind === 'LYRICS', null, `${sound[2]!.trim()}${sound[3] ? ` ${sound[3].trim()}` : ''}`, refs);
      continue;
    }
    const said = SPEAKER.exec(text);
    if (!said) { add('speech', false, null, text, refs); continue; }
    const name = said[1]!.trim();
    if (said[2]!.trim() && !speakers.some((s) => foldName(s) === foldName(name))) speakers.push(name);
    add('speech', false, name, said[2]!, refs);
  }
  return { title: title && !/^Scene \d+$/i.test(title) ? title : null, cues, speakers, several: rule < 0 && headings > 1 };
}
