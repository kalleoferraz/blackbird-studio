/** The longest reason of a rejection. */
export const REJECTION_MAX = 1000;
/** How a rejection's reason is marked, on screen and in what the assistants read. */
export const REJECTION_LABEL = 'Reason for rejection:';
/** A change an assistant suggests for the script. It is kept with the answer; nothing changes until a person accepts it. */
export const ACTIONS = ['add', 'edit', 'move', 'remove'] as const;
export const PARTS = ['chapter', 'segment', 'scene', 'cue', 'note'] as const;
export const PROPERTIES = ['none', 'title', 'text', 'type', 'character'] as const;
export const PLACES = ['none', 'in', 'before', 'after'] as const;
export type SuggestedPart = (typeof PARTS)[number];

/** `[K3F9QZ]`: a part of the script by its code; `N1`: a part that another suggestion of the same answer adds. */
export type PartLink = string;
export interface Suggestion {
  /** 1, 2 … within the talk; people and assistants speak of it by this. */
  no: number;
  action: (typeof ACTIONS)[number]; part: SuggestedPart;
  /** What is changed, moved or removed; empty for an addition. */
  link: PartLink;
  /** What an edit changes. A scene's title is its label. */
  property: (typeof PROPERTIES)[number];
  /** The new title, text, type or character's name. */
  value: string;
  /** Of an added cue (speech, sfx, music, lyrics) or note (comment, task), and who speaks. */
  type: string; character: string;
  place: (typeof PLACES)[number]; beside: PartLink;
  /** The name other suggestions of this answer use for what this one adds. */
  newCode: string;
  reason: string;
  /** What stood there when the assistant read it: an edit is refused when it changed since. Of what is moved or removed, its title or text. */
  was: string | null;
  state: 'open' | 'applying' | 'accepted' | 'rejected' | 'invalid';
  /** Why it cannot be accepted. */
  problem?: string;
  by?: string | null; at?: string | null;
  /** Why it was rejected, in the words of who did. */
  rejection?: string;
  /** What accepting it added. */
  created?: PartLink | null;
  /** The steps of undo that accepting it made, to take it back by. */
  steps?: string[];
}
const CODED = '[0-9A-HJKMNP-TV-Z]{6,26}';
/** A reason without the code of the part it is about, which stands above it as a link. Codes of other parts stay. */
export function withoutOwn(text: string, link: PartLink): string {
  const code = /^\[([0-9A-HJKMNP-TV-Z]{6,26})\]$/.exec(link)?.[1];
  if (!code || !text.includes(code)) return text.trim();
  return text
    // "Depois de [2XV77B], ouvir …": the words that only lead to the code go with it.
    .replace(new RegExp(`^[^[\\].!?]{0,30}\\[${code}\\]\\s*[,:;–—-]\\s*(\\p{L})`, 'u'), (_, first: string) => first.toUpperCase())
    .replace(new RegExp(`\\s*\\(?\\[${code}\\]\\)?`, 'g'), '').replace(/^[\s,;:.–—-]+/, '').replace(/[ \t]{2,}/g, ' ').trim();
}
/** Codes replaced by what the parts are called, for where they cannot be links. */
export const codesNamed = (text: string, nameOf: (code: string) => string | null): string => text.replace(new RegExp(`\\[(${CODED})\\]`, 'g'), (_, code: string) => { const n = nameOf(code); return n === null ? 'a part that is gone' : `"${n}"`; });
/** What accepting takes: a title or text is also a translator's to change, a note a reviewer's to write. */
export type Needs = 'text' | 'script' | 'notes';
export const needsOf = (s: Pick<Suggestion, 'action' | 'part' | 'property'>): Needs =>
  s.part === 'note' ? 'notes' : s.action === 'edit' && ((s.part === 'cue' && s.property === 'text') || s.part === 'chapter' || s.part === 'segment') ? 'text' : 'script';

/**
 * How each suggestion of a talk is called: numbered per assistant, from 1. `no`, which counts through the whole talk, stays its key.
 * By that count, not by place, so that an answer tried again later never renumbers what came after it.
 */
export function ownNumbers(messages: readonly { id: string; assistantId: string | null; suggestions?: readonly Suggestion[] | null }[]): (messageId: string, no: number) => number {
  const all = messages.flatMap((m, i) => (m.suggestions ?? []).map((s) => ({ key: `${m.id}:${s.no}`, who: m.assistantId, no: s.no, i }))).sort((a, b) => a.no - b.no || a.i - b.i);
  const last = new Map<string | null, number>(), out = new Map<string, number>();
  for (const s of all) { const n = (last.get(s.who) ?? 0) + 1; last.set(s.who, n); out.set(s.key, n); }
  return (messageId, no) => out.get(`${messageId}:${no}`) ?? no;
}

/** The sign a suggestion has in lists and counts; what cannot be made has the cross too. */
export const signOf = (s: Pick<Suggestion, 'state'>): 'open' | 'accepted' | 'rejected' => (s.state === 'accepted' ? 'accepted' : s.state === 'rejected' || s.state === 'invalid' ? 'rejected' : 'open');
