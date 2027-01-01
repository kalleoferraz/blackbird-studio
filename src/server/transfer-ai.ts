import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Q, Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { aiMessage, aiRun, aiThread, aiThreadAssistant, aiThreadCue, aiThreadRead, assistant, edition, llmModel, project, type AssistantContext } from '../db/schema.js';
import { shortRefs } from '../llm/context.js';
import { CURRENCIES, type CostParts, type Currency } from '../shared/llm.js';
import { ACTIONS, PARTS, PLACES, PROPERTIES, type Suggestion } from '../shared/suggestions.js';
import { MAX_ASSISTANT_PROMPT, NO_CONTEXT } from './assistants.js';
import { arr, bool, colour, date, fail, int, obj, oneOf, optDate, optInt, optStr, str, type Json } from './bundle-read.js';
import { projectOwner } from './owner.js';
import { messagesOf, runsOf } from './prompts.js';

/**
 * The AI part of a project file (Bible, decision log 2026-12-26): the assistants, the shared threads, and the private chats
 * of whoever exports. An export holds what that person can read in the app: another member's private chats are never in
 * it, and prompts and reading choices are only in the owner's. Keys, limits and the owner's prompt for all projects belong
 * to a person, not to the project. What was spent is shown in the talks, but counts for nobody after an import.
 *
 * As everywhere in the file, nothing is an id: assistants, threads and messages go by position, parts of the script by path.
 */

type Kind = 'chapter' | 'segment' | 'scene' | 'cue';
interface Part { kind: Kind; path: number[]; edition: number }
type Targets = Map<string, { kind: string; path: number[]; edition?: number }>;
const KINDS = ['chapter', 'segment', 'scene', 'cue'] as const;
const STATES = ['done', 'failed', 'stopped', 'interrupted'] as const;
const ORIGINS = ['brainstorm', 'cues', 'private', 'thread', 'note'] as const;

// A text names a part of the script by the end of its id, [AB12CD]. An imported part has another id, so the file has its
// place instead: [cue:0/1.2.3.4] is a cue in edition 0.
const CODE = /\[([0-9A-HJKMNP-TV-Z]{6,26})\]/g, PLACE = /\[(chapter|segment|scene|cue):(\d{1,2})\/(\d{1,7}(?:\.\d{1,7}){0,3})\]/g;

export async function aiOut(q: Q, o: { projectId: string; userId: string; prompt: string | null; /** In the order of the file's editions. */ editionPrompts: (string | null)[]; targets: Targets; noteNo: Map<string, number>; editionNo: Map<string, number> }): Promise<Json | null> {
  const { projectId, userId, targets } = o, owner = (await projectOwner(q, projectId)) === userId;
  const threads = await q.select().from(aiThread).where(and(eq(aiThread.projectId, projectId), or(eq(aiThread.kind, 'shared'), eq(aiThread.userId, userId)))).orderBy(asc(aiThread.createdAt), asc(aiThread.id));
  const talks = [];
  for (const t of threads) talks.push({ t, messages: await messagesOf(q, t.id) });
  // A removed assistant is there only for what it wrote.
  const wrote = new Set(talks.flatMap((x) => x.messages.map((m) => m.assistantId)));
  const bots = (await q.select({ a: assistant, provider: llmModel.provider, model: llmModel.model }).from(assistant).leftJoin(llmModel, eq(llmModel.id, assistant.modelId))
    .where(eq(assistant.projectId, projectId)).orderBy(asc(assistant.createdAt), asc(assistant.id))).filter(({ a }) => !a.removedAt || wrote.has(a.id));
  if (!bots.length && !talks.length && !(owner && (o.prompt || o.editionPrompts.some(Boolean)))) return null;
  const botNo = new Map(bots.map((b, i) => [b.a.id, i])), threadNo = new Map(threads.map((t, i) => [t.id, i]));
  const botOf = (id: string | null) => (id === null ? null : botNo.get(id) ?? null);

  const ends = new Map<string, string[]>(); // the last six characters of an id -> the parts that have them
  for (const [id, t] of targets) if ((KINDS as readonly string[]).includes(t.kind)) ends.set(id.slice(-6), [...(ends.get(id.slice(-6)) ?? []), id]);
  const place = (id: string): Part | null => { const t = targets.get(id); return t && (KINDS as readonly string[]).includes(t.kind) ? { kind: t.kind as Kind, path: t.path, edition: t.edition ?? 0 } : null; };
  const byPlace = (text: string) => text.replace(CODE, (all, code: string) => {
    const fits = (ends.get(code.slice(-6)) ?? []).filter((id) => id.endsWith(code)), p = fits.length === 1 ? place(fits[0]!) : null;
    return p ? `[${p.kind}:${p.edition}/${p.path.join('.')}]` : all;
  });
  // What was deleted since is left out.
  const readsOf = (c: AssistantContext) => ({ script: c.script, notes: !!c.notes, ...(c.characters === false ? { characters: false } : {}), ...(c.index === false ? { index: false } : {}), parts: c.parts.flatMap((x) => place(x.id) ?? []), documents: c.documents.flatMap((x) => targets.get(x)?.path ?? []), ...(c.hidden?.length ? { hidden: c.hidden.flatMap((x) => place(x) ?? []) } : {}) });
  const iso = (d: Date | null) => (d ? d.toISOString() : null);

  const ids = threads.map((t) => t.id);
  const team = ids.length ? await q.select().from(aiThreadAssistant).where(inArray(aiThreadAssistant.threadId, ids)) : [];
  const about = ids.length ? await q.select().from(aiThreadCue).where(inArray(aiThreadCue.threadId, ids)) : [];
  const threadsOut = [];
  for (const { t, messages } of talks) {
    const runs = await runsOf(q, messages.filter((m) => m.kind === 'assistant').map((m) => m.id)), no = new Map(messages.map((m, i) => [m.id, i]));
    threadsOut.push({
      kind: t.kind, title: t.title, ...(t.context ? { reads: readsOf(t.context) } : {}), createdAt: iso(t.createdAt), updatedAt: iso(t.updatedAt),
      ...(t.kind === 'private' ? { with: botOf(t.assistantId) } : {
        edition: o.editionNo.get(t.editionId ?? '') ?? 0, prompt: t.prompt, lead: botOf(t.leadId), team: team.filter((x) => x.threadId === t.id).flatMap((x) => botOf(x.assistantId) ?? []).sort((a, b) => a - b),
        about: about.flatMap((x) => { const p = x.threadId === t.id ? place(x.cueId) : null; return p ? [p.path] : []; }).sort((a, b) => a.join('.').localeCompare(b.join('.'), 'en', { numeric: true })),
        mine: t.startedBy === userId, origin: t.origin, from: t.fromThreadId === null ? null : threadNo.get(t.fromThreadId) ?? null, note: t.noteId === null ? null : o.noteNo.get(t.noteId) ?? null,
      }),
      messages: messages.map((m) => {
        const r = runs.get(m.id), focus = m.focusCueId ? place(m.focusCueId) : null, busy = m.state === 'waiting' || m.state === 'running';
        return {
          kind: m.kind, text: byPlace(m.text), createdAt: iso(m.createdAt),
          // Who decided is a member, and not in the file.
          ...(m.suggestions?.length ? { suggestions: m.suggestions.map((s) => ({ ...s, by: undefined, link: byPlace(s.link), beside: byPlace(s.beside), created: s.created ? byPlace(s.created) : undefined, value: byPlace(s.value), reason: byPlace(s.reason), state: s.state === 'applying' ? 'open' : s.state })) } : {}),
          // Members are not in the file: what others wrote has no name.
          ...(m.kind === 'assistant' ? { assistant: botOf(m.assistantId), answers: m.promptId === null ? null : no.get(m.promptId) ?? null, asLead: m.asLead } : { mine: m.userId === userId }),
          ...(focus ? { focus } : {}), state: busy ? 'interrupted' : m.state, ...(m.ending ? { ending: m.ending } : {}), ...(m.error ? { error: m.error } : {}),
          ...(m.movedAt ? { movedAt: iso(m.movedAt) } : {}), ...(m.removedAt ? { removedAt: iso(m.removedAt) } : {}), ...(m.wellDone ? { wellDone: true } : {}),
          ...(r ? { run: { provider: r.provider, model: r.model, input: r.input, cached: r.cached, cacheWrite: r.cacheWrite, output: r.output, reasoning: r.reasoning, webSearches: r.webSearches, currency: r.currency, cost: r.cost, ...(r.costParts ? { costParts: r.costParts } : {}), guessed: r.guessed } } : {}),
        };
      }),
    });
  }
  return {
    ...(owner ? { prompt: o.prompt, ...(o.editionPrompts.some(Boolean) ? { editionPrompts: o.editionPrompts.flatMap((prompt, edition) => (prompt ? [{ edition, prompt }] : [])) } : {}) } : {}),
    assistants: bots.map(({ a, provider, model }) => ({
      nickname: a.nickname, colour: a.colour, model: provider && model ? { provider, model } : null, ...(a.removedAt ? { removed: true } : {}),
      ...(owner && !a.removedAt ? { prompt: a.prompt } : {}),
    })),
    threads: threadsOut,
  };
}

function suggestionIn(v: unknown, w: string): Suggestion {
  const s = obj(v, w), text = (k: string, max: number) => str(s[k] ?? '', `${w}.${k}`, max, 0);
  return {
    no: int(s.no, `${w}.no`, 1, 1_000_000), action: oneOf(s.action, `${w}.action`, ACTIONS), part: oneOf(s.part, `${w}.part`, PARTS), link: text('link', 80), property: oneOf(s.property ?? 'none', `${w}.property`, PROPERTIES), value: text('value', 40_000),
    type: text('type', 16), character: text('character', 200), place: oneOf(s.place ?? 'none', `${w}.place`, PLACES), beside: text('beside', 80), newCode: text('newCode', 8), reason: text('reason', 4000), was: s.was === null || s.was === undefined ? null : text('was', 40_000),
    state: oneOf(s.state ?? 'open', `${w}.state`, ['open', 'accepted', 'rejected', 'invalid'] as const), ...(s.problem ? { problem: text('problem', 500) } : {}), at: optDate(s.at, `${w}.at`)?.toISOString() ?? null, by: null, created: s.created ? text('created', 80) : null, ...(s.rejection ? { rejection: text('rejection', 1000) } : {}),
  };
}

/** `exists`: whether a path names something in the file. */
export function parseAi(raw: unknown, file: { exists: (kind: string, path: number[], edition?: number) => boolean; documents: number; notes: number; editions: number }) {
  if (raw === undefined || raw === null) return null; // older files, and projects without
  const o = obj(raw, 'ai'), names = new Set<string>();
  const list = (v: unknown, w: string, max: number) => (v === undefined || v === null ? [] : arr(v, w, max));
  const below = (v: unknown, w: string, n: number): number | null => { const x = optInt(v, w, 0, 1_000_000); return x !== null && x >= n ? fail(w, 'refers to something that is not in the file') : x; };
  const path = (v: unknown, w: string) => arr(v, w, 4).map((n, i) => int(n, `${w}[${i}]`, 0, 1_000_000));
  const part = (v: unknown, w: string): Part => {
    const t = obj(v, w), p = { kind: oneOf(t.kind, `${w}.kind`, KINDS), path: path(t.path, `${w}.path`), edition: optInt(t.edition, `${w}.edition`, 0, 99) ?? 0 };
    return file.exists(p.kind, p.path, p.edition) ? p : fail(w, 'points at something that is not in the file');
  };
  const partsOf = (v: unknown, w: string): CostParts => {
    const c = obj(v, w), of = (k: keyof CostParts) => { const n = c[k]; return typeof n === 'number' && n >= 0 && n < 1e7 ? n : fail(`${w}.${k}`, 'expected an amount'); };
    return { input: of('input'), cacheRead: of('cacheRead'), cacheWrite: of('cacheWrite'), output: of('output'), webSearch: of('webSearch') };
  };
  const readsIn = (v: unknown, w: string) => {
    if (v === undefined || v === null) return null;
    const r = obj(v, w);
    return {
      script: bool(r.script ?? false, `${w}.script`), notes: bool(r.notes ?? false, `${w}.notes`), characters: bool(r.characters ?? true, `${w}.characters`), index: bool(r.index ?? true, `${w}.index`),
      parts: list(r.parts, `${w}.parts`, 2000).map((x, k) => { const p = part(x, `${w}.parts[${k}]`); return p.kind === 'cue' ? fail(`${w}.parts[${k}]`, 'expected a chapter, segment or scene') : p; }),
      documents: list(r.documents, `${w}.documents`, 2000).map((x, k) => below(x, `${w}.documents[${k}]`, file.documents)!),
      hidden: list(r.hidden, `${w}.hidden`, 200).map((x, k) => { const p = part(x, `${w}.hidden[${k}]`); return p.kind === 'scene' ? p : fail(`${w}.hidden[${k}]`, 'expected a scene'); }),
    };
  };
  const assistants = list(o.assistants, 'ai.assistants', 1000).map((v, i) => {
    const w = `ai.assistants[${i}]`, a = obj(v, w), m = a.model === null || a.model === undefined ? null : obj(a.model, `${w}.model`), removed = bool(a.removed ?? false, `${w}.removed`);
    const nickname = str(a.nickname, `${w}.nickname`, 60);
    if (!removed) { if (names.has(nickname.toLowerCase())) fail(`${w}.nickname`, 'used twice'); names.add(nickname.toLowerCase()); }
    return {
      nickname, removed, colour: colour(a.colour, `${w}.colour`), prompt: str(a.prompt ?? '', `${w}.prompt`, MAX_ASSISTANT_PROMPT, 0),
      model: m && { provider: str(m.provider, `${w}.model.provider`, 16), model: str(m.model, `${w}.model.model`, 128) },
      // Files of 2026-12-26 had this on the assistant: its talks take it over.
      reads: readsIn(a.reads, `${w}.reads`),
    };
  });
  const bot = (v: unknown, w: string) => below(v, w, assistants.length);
  const rawThreads = list(o.threads, 'ai.threads', 20_000), chatted = new Set<number>();
  let total = 0;
  const threads = rawThreads.map((v, i) => {
    const w = `ai.threads[${i}]`, t = obj(v, w), kind = oneOf(t.kind, `${w}.kind`, ['private', 'shared'] as const);
    const shared = kind === 'shared', edition = shared ? below(t.edition ?? 0, `${w}.edition`, file.editions)! : 0, withBot = shared ? null : bot(t.with, `${w}.with`);
    if (!shared) {
      if (withBot === null || assistants[withBot]!.removed || chatted.has(withBot)) fail(`${w}.with`, 'expected one private chat for each assistant');
      chatted.add(withBot!);
    }
    const team = [...new Set(list(shared ? t.team : [], `${w}.team`, 100).map((x, k) => bot(x, `${w}.team[${k}]`)!))], lead = shared ? bot(t.lead, `${w}.lead`) : null;
    if (lead !== null && !team.includes(lead)) fail(`${w}.lead`, 'the lead is one of the team');
    const rawMessages = list(t.messages, `${w}.messages`, 100_000);
    if ((total += rawMessages.length) > 200_000) fail('ai.threads', 'too many messages');
    const seen: { kind: string }[] = [];
    const messages = rawMessages.map((x, k) => {
      const wm = `${w}.messages[${k}]`, m = obj(x, wm), mk = oneOf(m.kind, `${wm}.kind`, ['user', 'assistant', 'topic'] as const), r = m.run === undefined || m.run === null ? null : obj(m.run, `${wm}.run`);
      const answers = mk === 'assistant' ? below(m.answers, `${wm}.answers`, k) : null, count = (n: string) => optInt(r![n], `${wm}.run.${n}`, 0, 4_000_000_000);
      if (answers !== null && seen[answers]!.kind !== 'user') fail(`${wm}.answers`, 'an answer follows a person\'s message');
      seen.push({ kind: mk });
      const cost = r?.cost ?? null;
      if (cost !== null && (typeof cost !== 'number' || !(cost >= 0 && cost < 1e7))) fail(`${wm}.run.cost`, 'expected an amount');
      return {
        kind: mk, text: str(m.text ?? '', `${wm}.text`, 2_000_000, 0), createdAt: date(m.createdAt, `${wm}.createdAt`), mine: bool(m.mine ?? false, `${wm}.mine`),
        assistant: mk === 'assistant' ? bot(m.assistant, `${wm}.assistant`) : null, answers, asLead: bool(m.asLead ?? false, `${wm}.asLead`),
        focus: m.focus === undefined || m.focus === null ? null : part(m.focus, `${wm}.focus`), state: oneOf(m.state ?? 'done', `${wm}.state`, STATES),
        suggestions: list(m.suggestions, `${wm}.suggestions`, 200).map((v, n) => suggestionIn(v, `${wm}.suggestions[${n}]`)),
        ending: optStr(m.ending, `${wm}.ending`, 16), error: optStr(m.error, `${wm}.error`, 1000), wellDone: mk === 'assistant' && bool(m.wellDone ?? false, `${wm}.wellDone`), movedAt: optDate(m.movedAt, `${wm}.movedAt`), removedAt: optDate(m.removedAt, `${wm}.removedAt`),
        run: r && mk === 'assistant' ? {
          provider: str(r.provider, `${wm}.run.provider`, 16), model: str(r.model, `${wm}.run.model`, 128), input: count('input'), cached: count('cached'), cacheWrite: count('cacheWrite'), output: count('output'), reasoning: count('reasoning'), webSearches: count('webSearches'),
          currency: r.currency === null || r.currency === undefined ? null : oneOf(r.currency, `${wm}.run.currency`, CURRENCIES as readonly Currency[]), cost: cost as number | null, costParts: r.costParts ? partsOf(r.costParts, `${wm}.run.costParts`) : null, guessed: bool(r.guessed ?? false, `${wm}.run.guessed`),
        } : null,
      };
    });
    return {
      reads: readsIn(t.reads, `${w}.reads`) ?? assistants[withBot ?? lead ?? team[0] ?? -1]?.reads ?? null,
      kind, edition, with: withBot, title: optStr(t.title, `${w}.title`, 200), prompt: shared ? optStr(t.prompt, `${w}.prompt`, 15_000) : null, team, lead,
      about: list(shared ? t.about : [], `${w}.about`, 500).map((x, k) => { const p = path(x, `${w}.about[${k}]`); return file.exists('cue', p, edition) ? p : fail(`${w}.about[${k}]`, 'points at a cue that is not in the file'); }),
      mine: bool(t.mine ?? false, `${w}.mine`), origin: shared && t.origin ? oneOf(t.origin, `${w}.origin`, ORIGINS) : null, from: shared ? below(t.from, `${w}.from`, rawThreads.length) : null, note: shared ? below(t.note, `${w}.note`, file.notes) : null,
      createdAt: date(t.createdAt, `${w}.createdAt`), updatedAt: date(t.updatedAt, `${w}.updatedAt`), messages,
    };
  });
  // A text with a place that is not in the file keeps it as written.
  const editionPrompts = list(o.editionPrompts, 'ai.editionPrompts', 100).map((v, i) => {
    const w = `ai.editionPrompts[${i}]`, e = obj(v, w), edition = int(e.edition, `${w}.edition`, 0, 99);
    return { edition: edition < file.editions ? edition : fail(`${w}.edition`, 'refers to something that is not in the file'), prompt: str(e.prompt, `${w}.prompt`, MAX_ASSISTANT_PROMPT, 0) };
  });
  return { prompt: optStr(o.prompt, 'ai.prompt', MAX_ASSISTANT_PROMPT), editionPrompts, assistants, threads, exists: file.exists };
}

/** `partIds`: every chapter, segment, scene and cue made, over all editions. */
export async function writeAi(tx: Tx, ai: NonNullable<ReturnType<typeof parseAi>>, o: { projectId: string; userId: string; now: Date; editionIds: string[]; docIds: string[]; noteIds: string[]; partId: (kind: Kind, path: number[], edition: number) => string; partIds: string[] }): Promise<void> {
  const { projectId, userId, now } = o;
  if (ai.prompt) await tx.update(project).set({ aiPrompt: ai.prompt }).where(eq(project.id, projectId));
  for (const e of ai.editionPrompts) await tx.update(edition).set({ aiPrompt: e.prompt || null }).where(eq(edition.id, o.editionIds[e.edition]!));
  const models = await tx.select({ id: llmModel.id, provider: llmModel.provider, model: llmModel.model }).from(llmModel);
  const bots = ai.assistants.map((a, i) => {
    const at = new Date(now.getTime() + i); // they are listed by when they were made
    // One whose model is not offered in this installation waits until the owner chooses another.
    return { id: newUlid(), projectId, nickname: a.nickname, colour: a.colour, modelId: models.find((m) => m.provider === a.model?.provider && m.model === a.model.model)?.id ?? null, prompt: a.prompt, context: NO_CONTEXT, removedAt: a.removed ? now : null, createdAt: at, updatedAt: at };
  });
  if (bots.length) await tx.insert(assistant).values(bots);

  const codes = shortRefs(o.partIds);
  const byCode = (text: string) => text.replace(PLACE, (all, kind: Kind, ed: string, p: string) => {
    const where = p.split('.').map(Number);
    return ai.exists(kind, where, Number(ed)) ? `[${codes.get(o.partId(kind, where, Number(ed)))}]` : all;
  });
  type Reads = NonNullable<(typeof ai.threads)[number]['reads']>;
  const contextOf = (r: Reads): AssistantContext => ({ script: r.script, parts: r.script ? [] : r.parts.map((x) => ({ kind: x.kind as 'chapter' | 'segment' | 'scene', id: o.partId(x.kind, x.path, x.edition) })), documents: r.documents.map((n) => o.docIds[n]!), ...(r.notes ? { notes: true } : {}), ...(r.characters ? {} : { characters: false as const }), ...(r.index ? {} : { index: false as const }), ...(r.hidden.length ? { hidden: r.hidden.map((x) => o.partId(x.kind, x.path, x.edition)) } : {}) });
  const threadIds = ai.threads.map(() => newUlid());
  const messages: (typeof aiMessage.$inferInsert)[] = [], runs: (typeof aiRun.$inferInsert)[] = [];
  for (const [i, t] of ai.threads.entries()) {
    const context = t.reads && contextOf(t.reads);
    const threadId = threadIds[i]!, editionId = t.kind === 'shared' ? o.editionIds[t.edition]! : null;
    await tx.insert(aiThread).values({
      id: threadId, projectId, kind: t.kind, userId: t.kind === 'private' ? userId : null, assistantId: t.with === null ? null : bots[t.with]!.id, editionId, title: t.title, prompt: t.prompt, context, leadId: t.lead === null ? null : bots[t.lead]!.id,
      startedBy: t.kind === 'shared' && t.mine ? userId : null, origin: t.origin, noteId: t.note === null ? null : o.noteIds[t.note]!, createdAt: t.createdAt, updatedAt: t.updatedAt,
    });
    if (t.team.length) await tx.insert(aiThreadAssistant).values(t.team.map((n) => ({ threadId, assistantId: bots[n]!.id })));
    if (t.about.length) await tx.insert(aiThreadCue).values([...new Set(t.about.map((p) => o.partId('cue', p, t.edition)))].map((cueId) => ({ threadId, cueId })));
    if (t.kind === 'shared') await tx.insert(aiThreadRead).values({ threadId, userId, readAt: now }); // nothing in it is new
    let last = 0;
    const ids: string[] = [];
    for (const m of t.messages) {
      const at = Math.max(last + 1, m.createdAt.getTime()), id = newUlid(at), createdAt = new Date(at); // the original time, nudged only to keep the order
      last = at; ids.push(id);
      messages.push({ id, threadId, kind: m.kind, userId: m.kind !== 'assistant' && m.mine ? userId : null, assistantId: m.assistant === null ? null : bots[m.assistant]!.id, promptId: m.answers === null ? null : ids[m.answers]!, asLead: m.asLead,
        movedAt: m.movedAt, removedAt: m.removedAt, wellDone: m.wellDone, text: byCode(m.text), suggestions: m.suggestions.length ? m.suggestions.map((s) => ({ ...s, link: byCode(s.link), beside: byCode(s.beside), created: s.created && byCode(s.created), value: byCode(s.value), reason: byCode(s.reason) })) : null, focusCueId: m.focus ? o.partId(m.focus.kind, m.focus.path, m.focus.edition) : null, state: m.state, ending: m.ending, error: m.error, createdAt, updatedAt: createdAt });
      // Nobody pays (`payerId`) and no model learns from it (`modelId`): it only says what the answer cost where it was asked for.
      if (m.run) runs.push({ id: newUlid(at), projectId, messageId: id, assistantId: m.assistant === null ? null : bots[m.assistant]!.id, userId: m.answers !== null && t.messages[m.answers]!.mine ? userId : null, payerId: null, editionId, modelId: null,
        ...m.run, context: context ?? NO_CONTEXT, state: m.state, createdAt, finishedAt: createdAt });
    }
  }
  for (const [i, t] of ai.threads.entries()) if (t.from !== null) await tx.update(aiThread).set({ fromThreadId: threadIds[t.from]!, updatedAt: t.updatedAt }).where(eq(aiThread.id, threadIds[i]!));
  for (let i = 0; i < messages.length; i += 200) await tx.insert(aiMessage).values(messages.slice(i, i + 200));
  for (let i = 0; i < runs.length; i += 500) await tx.insert(aiRun).values(runs.slice(i, i + 500));
}
