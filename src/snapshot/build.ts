import { posix } from 'node:path';
import { chapterIndexLabel } from '../shared/chapter-index.js';
import { citedKeys, decodeHeading, documentKey, foldKey, mapLinks } from '../shared/documents.js';
import { safeFileName, sceneMarkdownLines } from '../shared/script-markdown.js';

export { safeFileName };

/**
 * Builds the snapshot files (Bible, section 6) from rows read in one consistent view. Pure functions: the
 * same rows always give the same text, so an unchanged project produces identical files and Git records
 * nothing.
 */
export interface Rows {
  project: Record<string, unknown>;
  characters: Record<string, unknown>[];
  chapters: Record<string, unknown>[];
  segments: Record<string, unknown>[];
  scenes: Record<string, unknown>[];
  lanes: Record<string, unknown>[];
  cues: Record<string, unknown>[];
  clips: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  references?: Record<string, unknown>[];
  documentGroups?: Record<string, unknown>[];
  documents?: Record<string, unknown>[];
  /** How generated takes were made (optional for callers that predate it). */
  generations?: Record<string, unknown>[];
  /** Sound-effect cues' generation settings. */
  sfx?: Record<string, unknown>[];
  /** Voices excluded from the project's voice searches. */
  voiceExclusions?: Record<string, unknown>[];
  assets: Record<string, unknown>[];
  /** The AI assistants, the shared threads and the owner's private chats (see aiRows in save.ts). */
  ai?: { assistants: Record<string, unknown>[]; threads: (Record<string, unknown> & { messages: Record<string, unknown>[] })[] };
}

type Obj = Record<string, any>;

const byPosition = (a: Obj, b: Obj) => a.position - b.position;

/** The label of each chapter (chapterIndexLabel). */
export function chapterIndexes(chapters: Obj[]): Map<string, string> {
  const sorted = [...chapters].sort(byPosition);
  const appendixes = sorted.filter((c) => c.appendix).map((c) => c.position as number);
  return new Map(sorted.map((c) => [c.id, chapterIndexLabel(c.position, c.appendix, appendixes)]));
}

/** Where each document goes in the snapshot: `Documents/<group>/<title>.md`, groups and documents in their order. */
function documentFiles(rows: Rows): { doc: Obj; path: string }[] {
  const out: { doc: Obj; path: string }[] = [];
  const used = new Set<string>();
  const free = (wanted: string, ext: string, id: string) => {
    const path = used.has((wanted + ext).toLowerCase()) ? `${wanted} (${id.slice(-4)})${ext}` : wanted + ext;
    used.add(path.toLowerCase());
    return path;
  };
  for (const g of [...((rows.documentGroups ?? []) as Obj[])].sort(byPosition)) {
    const folder = free(`Documents/${safeFileName(g.name)}`, '', g.id);
    for (const doc of ((rows.documents ?? []) as Obj[]).filter((d) => d.groupId === g.id).sort(byPosition)) {
      out.push({ doc, path: free(`${folder}/${safeFileName(doc.title)}`, '.md', doc.id) });
    }
  }
  return out;
}

/** A relative path as the target of a Markdown link. */
const linkTarget = (path: string) => encodeURI(path).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A heading as the anchor Git hosts give it. */
const anchor = (heading: string) => `#${encodeURI(heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-'))}`;

/** The documents as files: links by id become paths relative to the document (files as they lie in the library). */
function buildDocumentFiles(rows: Rows): Record<string, string> {
  const files = documentFiles(rows);
  const docPath = new Map(files.map((f) => [f.doc.id as string, f.path]));
  const assetPath = new Map((rows.assets as Obj[]).map((a) => [a.id as string, a.path as string]));
  return Object.fromEntries(files.map(({ doc, path }) => {
    const text = mapLinks(String(doc.textMd), (kind, id) => {
      const target = (kind === 'doc' ? docPath : assetPath).get(id);
      return target === undefined ? null : linkTarget(posix.relative(posix.dirname(path), target));
    }).replace(/(\]\([^)\s]*\.md)\?h=([^\s)]*)/g, (_all, target: string, h: string) => target + anchor(decodeHeading(h)));
    return [path, text === '' || text.endsWith('\n') ? text : text + '\n'];
  }));
}

/** JSON with a fixed key order and one key per line; dates are ISO strings. */
export function stableJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v as Obj).sort().map((k) => [k, norm((v as Obj)[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(value), null, 2) + '\n';
}

function omit(row: Obj, keys: string[]): Obj {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
}

export function buildProjectJson(rows: Rows): string {
  const indexes = chapterIndexes(rows.chapters as Obj[]);
  const clipsByCue = new Map<string, Obj[]>();
  for (const c of rows.clips as Obj[]) (clipsByCue.get(c.cueId) ?? clipsByCue.set(c.cueId, []).get(c.cueId)!).push(c);
  const group = (list: Obj[], key: string) => {
    const m = new Map<string, Obj[]>();
    for (const r of list) (m.get(r[key]) ?? m.set(r[key], []).get(r[key])!).push(r);
    return m;
  };
  const segmentsBy = group(rows.segments as Obj[], 'chapterId');
  const scenesBy = group(rows.scenes as Obj[], 'segmentId');
  const lanesBy = group(rows.lanes as Obj[], 'segmentId');
  const cuesBy = group(rows.cues as Obj[], 'sceneId');
  const sfxByCue = new Map((rows.sfx ?? []).map((x) => [x.cueId as string, x as Obj]));
  const genByClip = new Map((rows.generations ?? []).map((g) => [g.clipId as string, g as Obj]));
  const tree = [...(rows.chapters as Obj[])].sort(byPosition).map((ch) => ({
    ...omit(ch, ['projectId', 'position']),
    index: indexes.get(ch.id),
    segments: (segmentsBy.get(ch.id) ?? []).sort(byPosition).map((sc) => ({
      ...omit(sc, ['chapterId', 'position']),
      lanes: (lanesBy.get(sc.id) ?? []).sort(byPosition).map((l) => omit(l, ['segmentId'])),
      scenes: (scenesBy.get(sc.id) ?? []).sort(byPosition).map((sg) => ({
        ...omit(sg, ['segmentId', 'position']),
        cues: (cuesBy.get(sg.id) ?? []).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id)).map((q) => ({
          ...omit(q, ['sceneId', 'title']),
          ...(sfxByCue.has(q.id) ? { sfx: omit(sfxByCue.get(q.id)!, ['cueId']) } : {}),
          clips: (clipsByCue.get(q.id) ?? []).sort((a, b) => a.number - b.number).map((c) => {
            const g = genByClip.get(c.id);
            return { ...omit(c, ['cueId']), ...(g ? { generation: omit(g, ['projectId', 'clipId', 'id']) } : {}) };
          }),
        })),
      })),
    })),
  }));
  return stableJson({
    format: 1,
    project: omit(rows.project, ['revision', 'dirtySince', 'lastEditedAt', 'activeSessionId', 'documentsReady', 'trashHours']),
    characters: [...(rows.characters as Obj[])].sort((a, b) => Number(b.isNarrator) - Number(a.isNarrator) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((c) => omit(c, ['projectId'])),
    chapters: tree,
    // refKey and link left the note with the references (2026-11-29).
    notes: [...(rows.notes as Obj[])].sort((a, b) => a.id.localeCompare(b.id)).map((n) => omit(n, ['projectId', 'refKey', 'link'])),
    references: sortedReferences(rows).map((r) => omit(r, ['projectId'])),
    documentGroups: [...((rows.documentGroups ?? []) as Obj[])].sort(byPosition).map((g) => omit(g, ['projectId'])),
    // The text is kept here as stored (links by id); the files under Documents/ are the readable copy.
    documents: documentFiles(rows).map(({ doc, path }) => ({ ...omit(doc, ['projectId']), path })),
    assets: [...(rows.assets as Obj[])].sort((a, b) => a.path.localeCompare(b.path)).map((a) => omit(a, ['projectId', 'claimedBy', 'claimedAt', 'attempts'])),
    ...(rows.ai && (rows.ai.assistants.length || rows.ai.threads.length) ? { ai: {
      assistants: rows.ai.assistants.map((a) => omit(a, ['projectId', 'context'])),
      threads: rows.ai.threads.map((t) => ({ ...omit(t, ['projectId']), messages: t.messages.map((m) => omit(m, ['threadId'])) })),
    } } : {}),
    ...(rows.voiceExclusions?.length ? { voiceExclusions: [...(rows.voiceExclusions as Obj[])].sort((a, b) => a.voiceId.localeCompare(b.voiceId)).map((x) => omit(x, ['projectId', 'createdByUserId'])) } : {}),
  });
}

/** Each cue's references as `(REFKEY)` links into References.md at that key; `toRefs` is the path from the file to it. */
function cueRefs(rows: Rows, toRefs: string): (cueId: string) => { key: string; href: string }[] {
  const keys = new Map(namedReferences(rows).map((r) => [r.id as string, String(r.refKey)]));
  const byCue = new Map<string, { key: string; href: string }[]>();
  for (const n of [...(rows.notes as Obj[])].sort((a, b) => a.id.localeCompare(b.id))) {
    if (n.type !== 'reference' || !n.cueId || n.deletedAt || !n.referenceId) continue;
    const key = keys.get(n.referenceId);
    if (!key) continue;
    const list = byCue.get(n.cueId) ?? [];
    if (!list.some((x) => x.key === key)) list.push({ key, href: `${toRefs}${anchor(key)}` });
    byCue.set(n.cueId, list);
  }
  return (id) => byCue.get(id) ?? [];
}

function chapterMarkdown(ch: Obj, index: string, rows: Rows, characterName: Map<string, string>, heading: number, toRefs = 'References.md'): string {
  const refsOf = cueRefs(rows, toRefs);
  const segments = (rows.segments as Obj[]).filter((s) => s.chapterId === ch.id).sort(byPosition);
  const h = (n: number) => '#'.repeat(n);
  const narrators = new Set((rows.characters as Obj[]).filter((c) => c.isNarrator).map((c) => c.id as string));
  const out: string[] = [`${h(heading)} ${index} · ${ch.title}`];
  for (const sc of segments) {
    out.push('', `${h(heading + 1)} ${sc.title}`);
    // A hidden scene is in Project.json only.
    const scenes = (rows.scenes as Obj[]).filter((s) => s.segmentId === sc.id && !s.hidden).sort(byPosition);
    scenes.forEach((sg, i) => {
      if (i > 0) out.push('', '---');
      const cues = (rows.cues as Obj[]).filter((q) => q.sceneId === sg.id).map((q) => ({ id: q.id, type: q.type, lyrics: q.lyrics, startMs: q.startMs, text: q.textMd, characterId: q.characterId, refs: refsOf(q.id) }));
      out.push(...sceneMarkdownLines(sg.label, heading + 2, cues, (id) => (narrators.has(id) ? undefined : characterName.get(id))));
    });
  }
  return out.join('\n') + '\n';
}

export function buildMarkdownFiles(rows: Rows): Record<string, string> {
  const indexes = chapterIndexes(rows.chapters as Obj[]);
  const names = new Map((rows.characters as Obj[]).map((c) => [c.id as string, c.name as string]));
  const files: Record<string, string> = {};
  const chapters = [...(rows.chapters as Obj[])].sort(byPosition);
  const used = new Set<string>();
  for (const ch of chapters) {
    const index = indexes.get(ch.id)!;
    let name = `${index} - ${safeFileName(ch.title)}.md`;
    if (used.has(name.toLowerCase())) name = `${index} - ${safeFileName(ch.title)} (${ch.id.slice(-4)}).md`;
    used.add(name.toLowerCase());
    files[`Chapters/${name}`] = chapterMarkdown(ch, index, rows, names, 1, '../References.md');
  }
  const title = String(rows.project.title);
  const head = [`# ${title}`];
  if (rows.project.subtitle) head.push('', `_${rows.project.subtitle}_`);
  const body = chapters.map((ch) => chapterMarkdown(ch, indexes.get(ch.id)!, rows, names, 2)).join('\n');
  files['Script.md'] = head.join('\n') + '\n\n' + body;
  return files;
}

/** The sources, those that are documents under the key made from the document. */
const namedReferences = (rows: Rows): Obj[] => ((rows.references ?? []) as Obj[]).map((r) => {
  const doc = r.documentId && (rows.documents as Obj[] | undefined)?.find((d) => d.id === r.documentId);
  const group = doc && (rows.documentGroups as Obj[] | undefined)?.find((g) => g.id === doc.groupId);
  return doc && group ? { ...r, refKey: documentKey(group.name, doc.title) } : r;
});
const sortedReferences = (rows: Rows): Obj[] => namedReferences(rows).sort((a, b) => a.refKey.toLowerCase().localeCompare(b.refKey.toLowerCase()) || a.id.localeCompare(b.id));

/** Where a note sits, in words, for the generated lists. */
function placeNames(rows: Rows): (n: Obj) => string {
  const byId = (list: Record<string, unknown>[]) => new Map((list as Obj[]).map((x) => [x.id as string, x]));
  const chapters = byId(rows.chapters), segments = byId(rows.segments), scenes = byId(rows.scenes), cues = byId(rows.cues);
  const characters = byId(rows.characters), assets = byId(rows.assets);
  const indexes = chapterIndexes(rows.chapters as Obj[]);
  const chapter = (id: string) => `Chapter ${indexes.get(id)} · ${chapters.get(id)?.title ?? ''}`;
  const segment = (id: string) => `${chapter(segments.get(id)!.chapterId)} › ${segments.get(id)!.title}`;
  const scene = (id: string) => `${segment(scenes.get(id)!.segmentId)} › Scene ${scenes.get(id)!.position}`;
  const short = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 60);
  return (n) => {
    if (n.chapterId) return chapter(n.chapterId);
    if (n.segmentId) return segment(n.segmentId);
    if (n.sceneId) return scene(n.sceneId);
    if (n.cueId) return `${scene(cues.get(n.cueId)!.sceneId)} › “${short(String(cues.get(n.cueId)!.textMd ?? ''))}”`;
    if (n.documentId) return `Document ${(rows.documents as Obj[] | undefined)?.find((d) => d.id === n.documentId)?.title ?? ''}`;
    if (n.characterId) return `Character ${characters.get(n.characterId)?.name ?? ''}`;
    if (n.assetId) return `File ${assets.get(n.assetId)?.path ?? ''}`;
    return 'Media project';
  };
}

/** References.md: every source once, sorted by key, with the places that use it. */
export function buildReferencesMarkdown(rows: Rows): string {
  const place = placeNames(rows);
  const documents = documentFiles(rows);
  const out = ['# References'];
  const notes = [...(rows.notes as Obj[])].sort((a, b) => a.id.localeCompare(b.id));
  // Uses in hidden scenes are not listed, as those scenes are in no Markdown file.
  const away = new Set((rows.scenes as Obj[]).filter((s) => s.hidden).map((s) => s.id)), hidden = new Set([...away, ...(rows.cues as Obj[]).filter((q) => away.has(q.sceneId)).map((q) => q.id)]);
  for (const r of sortedReferences(rows)) {
    out.push('', `## ${r.refKey}`);
    if (r.link) out.push('', `<${r.link}>`);
    const target = r.documentId && documents.find((d) => d.doc.id === r.documentId);
    if (target) out.push('', `Document: [${target.doc.title}](${linkTarget(target.path)})`);
    const citing = documents.filter((d) => citedKeys(String(d.doc.textMd)).has(foldKey(String(r.refKey))));
    if (citing.length) out.push('', `Cited in: ${citing.map((d) => `[${d.doc.title}](${linkTarget(d.path)})`).join(', ')}`);
    if (String(r.textMd).trim()) out.push('', String(r.textMd).trim());
    const uses = notes.filter((n) => n.referenceId === r.id && !hidden.has(n.sceneId) && !hidden.has(n.cueId));
    out.push('');
    if (!uses.length) out.push('_Unused._');
    for (const n of uses) {
      const comment = String(n.textMd ?? '').replace(/\s+/g, ' ').trim();
      const heading = target && n.heading ? ` → [§ ${n.heading}](${linkTarget(target.path)}${anchor(n.heading)})` : '';
      out.push(`- ${place(n)}${heading}${comment ? `: ${comment}` : ''}`);
    }
  }
  return out.join('\n') + '\n';
}

export function buildSnapshotFiles(rows: Rows): Record<string, string> {
  return { 'Project.json': buildProjectJson(rows), 'References.md': buildReferencesMarkdown(rows), ...buildMarkdownFiles(rows), ...buildDocumentFiles(rows) };
}

/** The files of an edition other than the original, written under Editions/{lang} - {title}/ (Bible, section 5, Editions). */
export function buildEditionFiles(rows: Rows): Record<string, string> {
  return { 'References.md': buildReferencesMarkdown(rows), ...buildMarkdownFiles(rows) };
}
