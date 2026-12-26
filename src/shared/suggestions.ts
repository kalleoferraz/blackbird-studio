/** A change an assistant suggests for the script. It is kept with the answer; nothing changes until a person accepts it. */
export const ACTIONS = ['add', 'edit', 'move', 'remove'] as const;
export const PARTS = ['chapter', 'segment', 'scene', 'cue', 'note'] as const;
export const PROPERTIES = ['none', 'title', 'text', 'type', 'character'] as const;
export const PLACES = ['none', 'in', 'before', 'after'] as const;
export type SuggestedPart = (typeof PARTS)[number];

/** `[K3F9QZ]`: a part of the script by its code; `N1`: a part that another suggestion of the same answer adds. */
export type PartLink = string;
export interface Suggestion {
  /** S1, S2 … within the talk; people and assistants speak of it by this. */
  no: number;
  action: (typeof ACTIONS)[number]; part: SuggestedPart;
  /** What is changed, moved or removed; empty for an addition. */
  link: PartLink;
  /** What an edit changes. A scene's title is its label. */
  property: (typeof PROPERTIES)[number];
  /** The new title, text, type or character's name. */
  value: string;
  /** Of an added cue (speech, sfx, music) or note (comment, task), and who speaks. */
  type: string; character: string;
  place: (typeof PLACES)[number]; beside: PartLink;
  /** The name other suggestions of this answer use for what this one adds. */
  newCode: string;
  reason: string;
  /** What stood there when the assistant read it: an edit is refused when it changed since. */
  was: string | null;
  state: 'open' | 'applying' | 'accepted' | 'rejected' | 'invalid';
  /** Why it cannot be accepted. */
  problem?: string;
  by?: string | null; at?: string | null;
  /** What accepting it added. */
  created?: PartLink | null;
}
/** What accepting takes: a title or text is also a translator's to change, a note a reviewer's to write. */
export type Needs = 'text' | 'script' | 'notes';
export const needsOf = (s: Pick<Suggestion, 'action' | 'part' | 'property'>): Needs =>
  s.part === 'note' ? 'notes' : s.action === 'edit' && ((s.part === 'cue' && s.property === 'text') || s.part === 'chapter' || s.part === 'segment') ? 'text' : 'script';
