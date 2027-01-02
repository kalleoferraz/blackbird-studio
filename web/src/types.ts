import type { AppLocale } from '../../src/shared/app-locales.ts';
import type { CostView } from '../../src/shared/costs.ts';
import type { Review } from '../../src/shared/review.ts';
import type { CoverCrop } from '../../src/shared/cover.ts';
import type { Permission, Role } from '../../src/shared/permissions.ts';
export interface Me {
  user: { id: string; email: string; displayName: string; pictureId: string | null; /** The interface's language; null: not chosen yet. */ locale: AppLocale | null; isAdmin: boolean; developer: boolean; mustChangePassword: boolean };
  /** Chosen in Account settings: prices show, wherever a project leaves it to the person. */
  showCosts: boolean;
}

export interface ProjectCard {
  id: string;
  type: string;
  title: string;
  subtitle: string | null;
  language: string;
  role: 'author' | 'viewer';
  /** The role that applies to the project as a whole, and what it allows. */
  memberRole: Role;
  permissions: Permission[];
  costs?: CostView;
  createdAt: string;
  lastEditedAt: string | null;
  dirtySince: string | null;
  /** Saves since the last snapshot (0 when nothing is unsaved). */
  changesSinceSnapshot: number;
  lastSnapshotAt: string | null;
  chapterCount: number;
  sizeBytes: number;
  commentCount: number;
  referenceCount: number;
  openTaskCount: number;
  repoFolder: string | null;
  coverAssetId: string | null;
  /** The part of the cover shown in the Projects list; null shows the centred default. */
  coverCrop: CoverCrop | null;
}

export interface Language { code: string; label: string; name: string; flag: string }

/** An edition of a media project (Bible, section 5, Editions). */
export interface Edition {
  id: string; language: string; languageLabel: string; flag: string;
  title: string; subtitle: string | null; nickname: string | null;
  isOriginal: boolean; sourceEditionId: string | null; folder: string | null; coverAssetId: string | null; createdAt: string;
  sizeBytes?: number; lastEditedAt?: string | null;
  /** My role in this edition and, for a voice actor, my characters. */
  myRole?: Role; myCharacterIds?: string[];
}

export interface StorySegment { id: string; position: number; title: string; cueCount: number; sourceId?: string | null; toTranslate?: number;
  /** Missing in a story kept for offline use before 2026-12-26. */ scenes?: StoryScene[] }
export interface StoryScene { id: string; position: number; label: string | null; hidden?: boolean }
export interface StoryChapter { id: string; position: number; index: string; title: string; appendix: boolean; segments: StorySegment[]; sourceId?: string | null; toTranslate?: number }
export interface Story { chapters: StoryChapter[]; created?: string; edition?: string; sourceEditionId?: string | null }

export type CueType = 'speech' | 'sfx' | 'music';
export interface Clip {
  id: string; cueId: string; number: number; assetId: string; name: string;
  /** The file's place in the library, file name included. */
  path: string;
  offsetMs: number; lengthMs: number; gainDb: number; fadeInMs: number; fadeOutMs: number; loops: number;
  /** Audio settings: speed (pitch kept), pitch in cents (speed kept) and the volume envelope [ms, dB]. lengthMs is the playing time; the piece of the file is lengthMs * speed. */
  speed: number; pitchCents: number; volumePoints: [number, number][] | null; speedPoints: [number, number][] | null; pitchPoints: [number, number][] | null;
  origin: 'human-recorded' | 'generated' | 'voice-converted' | 'uploaded';
  createdAt: string;
  /** The level was set automatically to the target loudness (limited: held back to avoid clipping or too much boost); null once set by hand. */
  levelAuto: 'auto' | 'limited' | null;
  assetDurationMs: number | null; status: 'pending' | 'processing' | 'ready' | 'failed'; hasPeaks: boolean; light: boolean; fileMissing: boolean;
  /** Editions: a take picked from an earlier edition; its file belongs to that edition. */
  pointer?: boolean;
}
export interface Cue {
  id: string; laneId: string; type: CueType; /** Of a music cue: the words of a song. It has no audio for now. */ lyrics?: boolean; characterId: string | null;
  startMs: number; lengthMs: number; lengthAuto: boolean; muted: boolean; text: string; clipId: string | null; clips: Clip[];
  /** Editions: the linked cue in the source edition. */
  sourceId?: string | null;
  /** What waits to be reviewed on the cue (src/shared/review.ts), with details for that nature. */
  review?: Review | null; reviewInfo?: Record<string, unknown> | null;
}
export interface Scene { id: string; position: number; label: string | null; /** Folded in the script and skipped by the player. */ hidden?: boolean; startMs: number; lengthMs: number; cues: Cue[] }
export interface Lane { id: string; title: string; colour: string; characterId: string | null; position: number; auto: boolean;
  /** Mute and solo: see silentLanes (nav.ts). */
  muted: boolean; solo: boolean }
export interface SegmentContent {
  segment: { id: string; title: string; chapterId: string; chapterTitle: string; projectId: string;
    /** The segment's number in its chapter, and the chapter's index as in file names (`01`, or `03B` for an appendix). */
    position: number; chapterIndex: string };
  project: { id: string; title: string; type: string; language: string };
  scenes: Scene[];
  lanes: Lane[];
  created?: string;
}

export interface Character {
  id: string; name: string; isNarrator: boolean; colour: string; description: string | null;
  folder: string | null; pictureAssetId: string | null; cueCount?: number;
  /** Editions: name and description are not translated in this edition yet (the source's text shows, in orange). */
  toTranslate?: boolean;
  review?: Review | null;
  /** The ElevenLabs voice (Bible, decision log 2026-11-20). */
  voice?: { id: string; name: string; source: 'account' | 'public' | 'clone' | 'designed' | null } | null;
  /** "Voice Settings": directions added to every generation as audio tags. */
  voiceDirection?: string | null;
  voiceSettings?: VoiceSettings | null;
}
export interface VoiceSettings { stability?: number | null; similarity?: number | null; style?: number | null; speed?: number | null; speakerBoost?: boolean | null }
export interface Member { userId: string; name: string; pictureId?: string | null; email: string; role: 'author' | 'viewer'; owner?: boolean; costs: CostView; addedAt: string; editions?: { editionId: string; role: string; characterIds?: string[] }[] }

export interface LibFolder { name: string; path: string; managed: boolean; writable: boolean }
export interface LibFile {
  id: string; name: string; path: string; kind: 'audio' | 'image' | 'video' | 'document' | 'other';
  size: number; sizeLightweight: number | null; hasLightweight: boolean; width: number | null; height: number | null;
  status: 'pending' | 'processing' | 'ready' | 'failed'; hasPeaks: boolean; error: string | null;
  format: string | null; durationMs: number | null; sampleRate: number | null; channels: number | null;
  fileState: 'ok' | 'missing' | 'changed'; earlierCover: boolean; createdAt: string; usage?: string[];
  /** Editions: a take picked from an earlier edition, shown where the take would be; the file lives where that edition keeps it. */
  pointer?: boolean;
}
export interface LibListing { folder: string; canEdit: boolean; writable: boolean; folders: LibFolder[]; files: LibFile[] }

export type NoteType = 'comment' | 'task' | 'reference';
export type NoteTargetKind = 'chapter' | 'segment' | 'scene' | 'cue' | 'asset' | 'character' | 'document';
export interface NotePlace {
  chapterId: string | null; segmentId: string | null; sceneId: string | null; cueId: string | null; assetId: string | null; characterId: string | null; documentId: string | null;
  label: string | null; sceneNo: number | null; cueStartMs: number | null;
}
export interface NoteItem {
  id: string; type: NoteType; textMd: string;
  /** A reference note: the source it uses. With an empty `textMd` the note shows `refText`, its description. */
  referenceId: string | null; refKey: string | null; link: string | null; refText: string | null; refDocumentId: string | null;
  /** A reference to a document: the heading it points at. */
  heading: string | null;
  authorKind: 'user' | 'system' | 'llm'; author: { id: string; name: string; pictureId?: string | null } | null;
  doneAt: string | null; doneBy: { id: string; name: string } | null;
  target: { kind: NoteTargetKind; id: string } | null; place: NotePlace;
  rootNoteId: string | null; replyToNoteId: string | null; createdAt: string; editedAt: string | null; deleted: boolean;
}
/** A source: one per key; reference notes use it. */
export interface ReferenceItem { id: string; refKey: string; link: string | null; documentId: string | null; textMd: string; uses: number;
  /** The documents that cite it with `[@key]`. */
  citedIn: string[] }
/** Documents: the groups with their documents, in order. */
export interface DocGroup { id: string; name: string; documents: { id: string; title: string; updatedAt: string; headings: string[]; links: { documentId: string; heading: string | null }[] }[]; created?: string }
/** A place to bring into view in a document: a citation, a heading, or a link (its stored target). */
export interface DocSpot { cite?: string; heading?: string; link?: string }
export interface DocContent { id: string; groupId: string; title: string; textMd: string; revision: number; updatedAt: string }
/** Where the reader is in the script: the Notes panel opens and highlights this path. */
export interface NoteFocus {
  chapterId: string | null; segmentId: string | null; sceneId: string | null; sceneNo: number | null;
  cueId: string | null; cueLabel: string | null;
  /** The document open in the centre, if any. */
  documentId?: string | null;
}
/** A request to show one place in the Notes panel (from a cue's notes icon or a Library badge). */
export interface NoteRequest {
  n: number; chapterId?: string | null; segmentId?: string | null; sceneId?: string | null; cueId?: string | null; assetId?: string | null; characterId?: string | null; documentId?: string | null;
}
