// The edits that work offline (claude/offline-edits-plan.md): each route below says where its result is kept, gives new
// rows their ids before sending, and knows how to apply the edit to the kept copy when the server cannot be reached.
// The browser's result is an approximation (a new cue's timing and lane); the server's answer replaces it at sync.
// Every other write needs a connection.
import type { Character, Cue, CueType, DocContent, DocGroup, Lane, ProjectCard, Scene, SegmentContent, Story, StoryChapter } from '../types.ts';
import { editionParam } from '../edition.ts';
import { estimateSpeechMs, MIN_CUE_MS } from '../../../src/shared/estimate.ts';
import { cutText } from '../../../src/shared/cue-cut.ts';
import { newUlid } from './ids.ts';

/** Where the edit happens: the call site says which segment or document it is in, and the project. */
export interface Where { projectId: string; segmentId?: string; docId?: string }

/** A route that can be edited offline. */
export interface Route {
  /** What the change is, for the list of waiting edits. */
  label: string;
  /** The kept addresses this edit changes (its answer is kept at the first one). */
  kept: (where: Where, url: string) => string[];
  /** Ids the edit changes, for highlighting. */
  targets: (url: string, body: Body, where: Where) => string[];
  /** Gives new rows their ids (the same online and offline). */
  ids?: (body: Body) => Body;
  /** The kept copy with the edit applied, and the values the edit was based on (sent as `base`). Null: cannot be done offline. */
  apply: (ctx: ApplyCtx, url: string, body: Body) => Promise<{ result: unknown; base?: Body; also?: [string, unknown][] } | null>;
}
export type Body = Record<string, any>;
interface ApplyCtx { where: Where; read: <T>(url: string) => Promise<T | null> }

const ID = '([0-9A-HJKMNP-TV-Z]{26})';
const idOf = (url: string, re: RegExp) => re.exec(url.split('?')[0]!)![1]!;
const storyUrl = (w: Where) => `/api/projects/${w.projectId}/story${editionParam(w.projectId)}`;
const segUrl = (w: Where) => `/api/segments/${w.segmentId}`;
const clone = <T>(v: T): T => structuredClone(v);

// ---- segment content -----------------------------------------------------------------------

async function onSegment(ctx: ApplyCtx, fn: (c: SegmentContent) => Body | undefined | null | false): Promise<{ result: unknown; base?: Body } | null> {
  const kept = await ctx.read<SegmentContent>(segUrl(ctx.where));
  if (!kept) return null;
  const c = clone(kept);
  const base = fn(c);
  if (base === false) return null;
  renumber(c);
  return { result: c, ...(base ? { base } : {}) };
}

/** Scene positions and times, as the server keeps them: scenes 1..n, each as long as its last cue's end. */
function renumber(c: SegmentContent) {
  let at = 0;
  c.scenes.forEach((s, i) => {
    s.position = i + 1;
    s.startMs = at;
    s.lengthMs = s.cues.reduce((m, q) => Math.max(m, q.startMs + q.lengthMs), 0);
    at += s.lengthMs;
  });
}

const cueIn = (c: SegmentContent, id: string): [Scene, number] | null => {
  for (const s of c.scenes) { const i = s.cues.findIndex((q) => q.id === id); if (i >= 0) return [s, i]; }
  return null;
};
const sceneIn = (c: SegmentContent, id: string) => c.scenes.findIndex((s) => s.id === id);

/** Moves the cues from `from` on by `delta` (a cue inserted, longer or removed). */
const ripple = (s: Scene, from: number, delta: number) => { for (const q of s.cues.slice(from)) q.startMs = Math.max(0, q.startMs + delta); };

const LANE: Record<CueType, { title: string; colour: string }> = { speech: { title: 'Speech', colour: '#B5A89F' }, sfx: { title: 'SFX', colour: '#8C7F78' }, music: { title: 'Music', colour: '#CFC3B8' } };

/** The lane a cue goes on: its character's, else one of its type, else a new one (the server makes the real one at sync). */
async function laneFor(ctx: ApplyCtx, c: SegmentContent, type: CueType, characterId: string | null): Promise<string> {
  const found = type === 'speech' && characterId ? c.lanes.find((l) => l.characterId === characterId)
    : c.lanes.find((l) => l.characterId === null && l.title.startsWith(LANE[type].title));
  if (found) return found.id;
  let title = LANE[type].title, colour = LANE[type].colour;
  if (type === 'speech' && characterId) {
    const chars = await ctx.read<{ characters: Character[] }>(`/api/projects/${ctx.where.projectId}/characters${editionParam(ctx.where.projectId)}`);
    const ch = chars?.characters.find((x) => x.id === characterId);
    if (ch) { title = ch.name; colour = ch.colour; }
  }
  const lane: Lane = { id: newUlid(), title, colour, characterId: type === 'speech' ? characterId : null, position: c.lanes.length + 1, auto: true, muted: false, solo: false };
  c.lanes.push(lane);
  return lane.id;
}

const lengthOf = (c: SegmentContent, type: CueType, text: string) => (type === 'speech' ? estimateSpeechMs(text, c.project.language) : MIN_CUE_MS);
const hasAudio = (q: Cue) => q.clips.length > 0;

const SEGMENT_ROUTES: [string, RegExp, Route][] = [
  ['POST', new RegExp(`^/api/scenes/${ID}/cues$`), {
    label: 'New cue', kept: (w) => [segUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: (ctx, url, b) => onSegment(ctx, (c) => {
      const s = c.scenes[sceneIn(c, idOf(url, /^\/api\/scenes\/([^/]+)/))];
      if (!s) return false;
      const at = b.afterCueId ? s.cues.findIndex((q) => q.id === b.afterCueId) + 1 : 0;
      if (b.afterCueId && at === 0) return false;
      const prev = s.cues[at - 1];
      const type: CueType = b.type ?? prev?.type ?? 'speech';
      const characterId = type === 'speech' ? (b.characterId !== undefined ? b.characterId : prev?.characterId ?? null) : null;
      const text = b.text ?? '';
      const lengthMs = lengthOf(c, type, text);
      const startMs = prev ? prev.startMs + prev.lengthMs : 0;
      ripple(s, at, lengthMs);
      s.cues.splice(at, 0, { id: b.id, laneId: '', type, characterId, startMs, lengthMs, lengthAuto: true, muted: false, text, clipId: null, clips: [], review: null });
      (c as SegmentContent & { created?: string }).created = b.id;
      return undefined;
    }).then(async (r) => {
      if (!r) return r;
      const c = r.result as SegmentContent;
      const found = cueIn(c, b.id)!;
      const q = found[0].cues[found[1]]!;
      q.laneId = await laneFor(ctx, c, q.type, q.characterId);
      return r;
    }),
  }],
  ['PATCH', new RegExp(`^/api/cues/${ID}$`), {
    label: 'Cue', kept: (w) => [segUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/cues\/([^/]+)/)],
    apply: async (ctx, url, b) => {
      // Offline: the text, the type and the character; anything else (length, mute, review flags) needs a connection.
      if (Object.keys(b).some((k) => !['text', 'type', 'characterId'].includes(k))) return null;
      const id = idOf(url, /^\/api\/cues\/([^/]+)/);
      let lane: { type: CueType; characterId: string | null } | null = null;
      const r = await onSegment(ctx, (c) => {
        const f = cueIn(c, id);
        if (!f) return false;
        const q = f[0].cues[f[1]]!;
        const base: Body = {};
        for (const k of ['text', 'type', 'characterId'] as const) if (b[k] !== undefined) base[k] = q[k];
        const type: CueType = b.type ?? q.type;
        let characterId = b.characterId !== undefined ? b.characterId : q.characterId;
        if (type !== 'speech') characterId = null;
        if (type !== q.type || characterId !== q.characterId) lane = { type, characterId };
        q.type = type; q.characterId = characterId;
        if (b.text !== undefined) q.text = b.text;
        if (q.lengthAuto && (b.text !== undefined || b.type !== undefined)) {
          const next = lengthOf(c, type, q.text);
          ripple(f[0], f[1] + 1, next - q.lengthMs);
          q.lengthMs = next;
        }
        return base;
      });
      if (r && lane) {
        const c = r.result as SegmentContent;
        const f = cueIn(c, id)!;
        const l = lane as { type: CueType; characterId: string | null };
        f[0].cues[f[1]]!.laneId = await laneFor(ctx, c, l.type, l.characterId);
      }
      return r;
    },
  }],
  ['DELETE', new RegExp(`^/api/cues/${ID}$`), {
    label: 'Cue deleted', kept: (w) => [segUrl(w)],
    targets: () => [],
    apply: (ctx, url) => onSegment(ctx, (c) => {
      const f = cueIn(c, idOf(url, /^\/api\/cues\/([^/]+)/));
      if (!f) return false;
      const [gone] = f[0].cues.splice(f[1], 1);
      ripple(f[0], f[1], -gone!.lengthMs);
      return undefined;
    }),
  }],
  ['POST', new RegExp(`^/api/cues/${ID}/move$`), {
    label: 'Cue moved', kept: (w) => [segUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/cues\/([^/]+)/)],
    apply: (ctx, url, b) => onSegment(ctx, (c) => {
      const f = cueIn(c, idOf(url, /^\/api\/cues\/([^/]+)/));
      const to = c.scenes[sceneIn(c, b.sceneId)];
      if (!f || !to) return false;
      const [q] = f[0].cues.splice(f[1], 1);
      ripple(f[0], f[1], -q!.lengthMs);
      const at = b.afterCueId ? to.cues.findIndex((x) => x.id === b.afterCueId) + 1 : 0;
      if (b.afterCueId && at === 0) return false;
      const prev = to.cues[at - 1];
      q!.startMs = prev ? prev.startMs + prev.lengthMs : 0;
      ripple(to, at, q!.lengthMs);
      to.cues.splice(at, 0, q!);
      return undefined;
    }),
  }],
  ['POST', new RegExp(`^/api/cues/${ID}/split$`), {
    label: 'Cue split', kept: (w) => [segUrl(w)],
    targets: (u, b) => [idOf(u, /^\/api\/cues\/([^/]+)/), b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: (ctx, url, b) => onSegment(ctx, (c) => {
      // Offline only at a point in the text of a cue with no audio.
      const f = cueIn(c, idOf(url, /^\/api\/cues\/([^/]+)/));
      if (!f || b.textAt === undefined) return false;
      const q = f[0].cues[f[1]]!;
      if (hasAudio(q)) return false;
      const text = b.text ?? q.text;
      const [a, rest] = cutText(text, Math.max(0, Math.min(text.length, b.textAt)));
      const first = Math.max(MIN_CUE_MS, Math.round(q.lengthMs * (a.length / Math.max(1, text.length))));
      const second: Cue = { ...clone(q), id: b.id, text: rest, startMs: q.startMs + first, lengthMs: Math.max(MIN_CUE_MS, q.lengthMs - first), lengthAuto: false, clips: [], clipId: null };
      q.text = a; q.lengthMs = first; q.lengthAuto = false;
      f[0].cues.splice(f[1] + 1, 0, second);
      (c as SegmentContent & { created?: string }).created = b.id;
      return undefined;
    }),
  }],
  ['POST', new RegExp(`^/api/segments/${ID}/scenes$`), {
    label: 'New scene', kept: (w) => [segUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: (ctx, _url, b) => onSegment(ctx, (c) => {
      const by = b.beforeSceneId ?? b.afterSceneId;
      const near = by ? sceneIn(c, by) : -1;
      if (by && near < 0) return false;
      const at = !by ? c.scenes.length : b.beforeSceneId ? near : near + 1;
      c.scenes.splice(at, 0, { id: b.id, position: at + 1, label: b.label || `Scene ${at + 1}`, startMs: 0, lengthMs: 0, cues: [] });
      (c as SegmentContent & { created?: string }).created = b.id;
      return undefined;
    }),
  }],
  ['PATCH', new RegExp(`^/api/scenes/${ID}$`), {
    label: 'Scene change', kept: (w) => [segUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/scenes\/([^/]+)/)],
    apply: (ctx, url, b) => onSegment(ctx, (c) => {
      const s = c.scenes[sceneIn(c, idOf(url, /^\/api\/scenes\/([^/]+)/))];
      if (!s) return false;
      const base: Body = {};
      if ('label' in b) { base.label = s.label; s.label = b.label || null; }
      if ('hidden' in b) { base.hidden = !!s.hidden; s.hidden = b.hidden; }
      return base;
    }),
  }],
  ['POST', new RegExp(`^/api/scenes/${ID}/split$`), {
    label: 'Scene split', kept: (w) => [segUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: (ctx, url, b) => onSegment(ctx, (c) => {
      const i = sceneIn(c, idOf(url, /^\/api\/scenes\/([^/]+)/));
      const s = c.scenes[i];
      const at = s ? s.cues.findIndex((q) => q.id === b.beforeCueId) : -1;
      if (!s || at < 0) return false;
      const moving = s.cues.splice(at);
      const shift = moving[0]!.startMs;
      for (const q of moving) q.startMs -= shift;
      c.scenes.splice(i + 1, 0, { id: b.id, position: i + 2, label: `Scene ${i + 2}`, startMs: 0, lengthMs: 0, cues: moving });
      (c as SegmentContent & { created?: string }).created = b.id;
      return undefined;
    }),
  }],
  ['POST', new RegExp(`^/api/scenes/${ID}/merge-previous$`), {
    label: 'Scenes merged', kept: (w) => [segUrl(w)],
    targets: () => [],
    apply: (ctx, url) => onSegment(ctx, (c) => {
      const i = sceneIn(c, idOf(url, /^\/api\/scenes\/([^/]+)/));
      if (i < 1) return false;
      const prev = c.scenes[i - 1]!, s = c.scenes[i]!;
      const end = prev.cues.reduce((m, q) => Math.max(m, q.startMs + q.lengthMs), 0);
      for (const q of s.cues) { q.startMs += end; prev.cues.push(q); }
      c.scenes.splice(i, 1);
      return undefined;
    }),
  }],
  ['DELETE', new RegExp(`^/api/scenes/${ID}$`), {
    label: 'Scene deleted', kept: (w) => [segUrl(w)],
    targets: () => [],
    apply: (ctx, url) => onSegment(ctx, (c) => {
      const i = sceneIn(c, idOf(url, /^\/api\/scenes\/([^/]+)/));
      if (i < 0) return false;
      c.scenes.splice(i, 1);
      return undefined;
    }),
  }],
];

// ---- the story ---------------------------------------------------------------------------

async function onStory(ctx: ApplyCtx, fn: (s: Story) => Body | undefined | false): Promise<{ result: unknown; base?: Body } | null> {
  const kept = await ctx.read<Story>(storyUrl(ctx.where));
  if (!kept) return null;
  const s = clone(kept);
  const base = fn(s);
  if (base === false) return null;
  reindex(s);
  return { result: s, ...(base ? { base } : {}) };
}

/** Positions and file-name indexes as the server gives them: introductory chapters first (00A, 00B…), then 01, 02… */
function reindex(s: Story) {
  const intro = s.chapters.filter((c) => c.introductory), numbered = s.chapters.filter((c) => !c.introductory);
  s.chapters = [...intro, ...numbered];
  intro.forEach((c, i) => { c.index = `00${String.fromCharCode(65 + i)}`; });
  numbered.forEach((c, i) => { c.index = String(i + 1).padStart(2, '0'); });
  s.chapters.forEach((c, i) => { c.position = i + 1; c.segments.forEach((g, j) => { g.position = j + 1; }); });
}

const chapterOf = (s: Story, id: string) => s.chapters.find((c) => c.id === id);
const segmentOf = (s: Story, id: string): [StoryChapter, number] | null => {
  for (const c of s.chapters) { const i = c.segments.findIndex((g) => g.id === id); if (i >= 0) return [c, i]; }
  return null;
};

const STORY_ROUTES: [string, RegExp, Route][] = [
  ['POST', new RegExp(`^/api/projects/${ID}/chapters$`), {
    label: 'New chapter', kept: (w) => [storyUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: (ctx, _url, b) => onStory(ctx, (s) => {
      const introductory = !!b.introductory;
      const ch: StoryChapter = { id: b.id, position: 0, index: '', title: b.title, introductory, segments: [] };
      // At the end of its group: introductory chapters come before the numbered ones.
      s.chapters.splice(introductory ? s.chapters.filter((c) => c.introductory).length : s.chapters.length, 0, ch);
      s.created = b.id;
      return undefined;
    }),
  }],
  ['PATCH', new RegExp(`^/api/chapters/${ID}$`), {
    label: 'Chapter title', kept: (w) => [storyUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/chapters\/([^/]+)/)],
    apply: (ctx, url, b) => onStory(ctx, (s) => {
      if (b.introductory !== undefined) return false; // moving between the groups needs a connection
      const c = chapterOf(s, idOf(url, /^\/api\/chapters\/([^/]+)/));
      if (!c) return false;
      const base = { title: c.title };
      c.title = b.title;
      return base;
    }),
  }],
  ['POST', new RegExp(`^/api/chapters/${ID}/move$`), {
    label: 'Chapter moved', kept: (w) => [storyUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/chapters\/([^/]+)/)],
    apply: (ctx, url, b) => onStory(ctx, (s) => {
      const i = s.chapters.findIndex((c) => c.id === idOf(url, /^\/api\/chapters\/([^/]+)/));
      if (i < 0) return false;
      const c = s.chapters[i]!;
      const group = s.chapters.filter((x) => x.introductory === c.introductory);
      const lo = s.chapters.indexOf(group[0]!) + 1, hi = lo + group.length - 1;
      const to = Math.min(hi, Math.max(lo, b.position));
      s.chapters.splice(i, 1);
      s.chapters.splice(to - 1, 0, c);
      return undefined;
    }),
  }],
  ['DELETE', new RegExp(`^/api/chapters/${ID}$`), {
    label: 'Chapter deleted', kept: (w) => [storyUrl(w)],
    targets: () => [],
    apply: (ctx, url) => onStory(ctx, (s) => {
      const i = s.chapters.findIndex((c) => c.id === idOf(url, /^\/api\/chapters\/([^/]+)/));
      if (i < 0) return false;
      s.chapters.splice(i, 1);
      return undefined;
    }),
  }],
  ['POST', new RegExp(`^/api/chapters/${ID}/segments$`), {
    label: 'New segment', kept: (w) => [storyUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid(), sceneId: b.sceneId ?? newUlid() }),
    apply: async (ctx, url, b) => {
      const chapterId = idOf(url, /^\/api\/chapters\/([^/]+)/);
      const r = await onStory(ctx, (s) => {
        const c = chapterOf(s, chapterId);
        if (!c) return false;
        c.segments.push({ id: b.id, position: c.segments.length + 1, title: b.title, cueCount: 0, scenes: [{ id: b.sceneId, position: 1, label: 'Scene 1' }] });
        s.created = b.id;
        return undefined;
      });
      if (!r) return null;
      // The new segment opens offline too: its content, with its first scene.
      const s = r.result as Story;
      const c = chapterOf(s, chapterId)!;
      const card = await ctx.read<ProjectCard>(`/api/projects/${ctx.where.projectId}`);
      const content: SegmentContent = {
        segment: { id: b.id, title: b.title, chapterId, chapterTitle: c.title, projectId: ctx.where.projectId, position: c.segments.length, chapterIndex: c.index },
        project: { id: ctx.where.projectId, title: card?.title ?? '', type: card?.type ?? 'audiobook', language: card?.language ?? 'en-US' },
        scenes: [{ id: b.sceneId, position: 1, label: 'Scene 1', startMs: 0, lengthMs: 0, cues: [] }],
        lanes: [],
      };
      return { ...r, also: [[`/api/segments/${b.id}`, content]] };
    },
  }],
  ['PATCH', new RegExp(`^/api/segments/${ID}$`), {
    label: 'Segment title', kept: (w) => [storyUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/segments\/([^/]+)/)],
    apply: (ctx, url, b) => onStory(ctx, (s) => {
      const f = segmentOf(s, idOf(url, /^\/api\/segments\/([^/]+)/));
      if (!f) return false;
      const g = f[0].segments[f[1]]!;
      const base = { title: g.title };
      g.title = b.title;
      return base;
    }),
  }],
  ['POST', new RegExp(`^/api/segments/${ID}/move$`), {
    label: 'Segment moved', kept: (w) => [storyUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/segments\/([^/]+)/)],
    apply: (ctx, url, b) => onStory(ctx, (s) => {
      const f = segmentOf(s, idOf(url, /^\/api\/segments\/([^/]+)/));
      const to = chapterOf(s, b.chapterId);
      if (!f || !to) return false;
      const [g] = f[0].segments.splice(f[1], 1);
      const at = Math.min(to.segments.length, Math.max(0, b.position - 1));
      to.segments.splice(at, 0, g!);
      return undefined;
    }),
  }],
  ['DELETE', new RegExp(`^/api/segments/${ID}$`), {
    label: 'Segment deleted', kept: (w) => [storyUrl(w)],
    targets: () => [],
    apply: (ctx, url) => onStory(ctx, (s) => {
      const f = segmentOf(s, idOf(url, /^\/api\/segments\/([^/]+)/));
      if (!f) return false;
      f[0].segments.splice(f[1], 1);
      return undefined;
    }),
  }],
];

// ---- documents ----------------------------------------------------------------------------

const docsUrl = (w: Where) => `/api/projects/${w.projectId}/documents`;

const DOCUMENT_ROUTES: [string, RegExp, Route][] = [
  ['POST', new RegExp(`^/api/document-groups/${ID}/documents$`), {
    label: 'New document', kept: (w) => [docsUrl(w)],
    targets: (_u, b) => [b.id], ids: (b) => ({ ...b, id: b.id ?? newUlid() }),
    apply: async (ctx, url, b) => {
      const kept = await ctx.read<{ groups: DocGroup[] }>(docsUrl(ctx.where));
      const groupId = idOf(url, /^\/api\/document-groups\/([^/]+)/);
      const g = kept?.groups.find((x) => x.id === groupId);
      if (!kept || !g) return null;
      const tree = clone(kept);
      const now = new Date().toISOString();
      tree.groups.find((x) => x.id === groupId)!.documents.push({ id: b.id, title: b.title, updatedAt: now, headings: [], links: [] });
      const doc: DocContent = { id: b.id, groupId, title: b.title, textMd: '', revision: 0, updatedAt: now };
      return { result: { created: b.id, ...tree }, also: [[`/api/documents/${b.id}`, doc]] };
    },
  }],
  ['PATCH', new RegExp(`^/api/documents/${ID}$`), {
    label: 'Document', kept: (w, u) => [`/api/documents/${idOf(u, /^\/api\/documents\/([^/]+)/)}`, docsUrl(w)],
    targets: (u) => [idOf(u, /^\/api\/documents\/([^/]+)/)],
    apply: async (ctx, url, b) => {
      // Offline: the text and the title; moving it needs a connection.
      if (Object.keys(b).some((k) => !['textMd', 'revision', 'title'].includes(k))) return null;
      const id = idOf(url, /^\/api\/documents\/([^/]+)/);
      const kept = await ctx.read<DocContent>(`/api/documents/${id}`);
      if (!kept) return null;
      const doc = clone(kept);
      const base: Body = {};
      if (b.title !== undefined) { base.title = doc.title; doc.title = b.title; }
      if (b.textMd !== undefined) {
        // The server checks the revision the text was read at: the browser keeps counting, so the next edit follows this one.
        if (b.revision !== doc.revision) return null;
        doc.textMd = b.textMd; doc.revision += 1;
      }
      doc.updatedAt = new Date().toISOString();
      const also: [string, unknown][] = [];
      const tree = await ctx.read<{ groups: DocGroup[] }>(docsUrl(ctx.where));
      if (tree && b.title !== undefined) {
        const t = clone(tree);
        for (const g of t.groups) for (const d of g.documents) if (d.id === id) d.title = b.title;
        also.push([docsUrl(ctx.where), t]);
      }
      return { result: doc, ...(Object.keys(base).length ? { base } : {}), also };
    },
  }],
];

const ROUTES = [...SEGMENT_ROUTES, ...STORY_ROUTES, ...DOCUMENT_ROUTES];

/** The offline route of a write, if it has one. */
export function routeOf(method: string, url: string): Route | null {
  const path = url.split('?')[0]!;
  return ROUTES.find(([m, re]) => m === method && re.test(path))?.[2] ?? null;
}
