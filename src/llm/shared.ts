import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiMessage, aiRun, aiThread, aiThreadAssistant, aiThreadCue, assistant, type AssistantContext } from '../db/schema.js';
import { accessTo } from '../server/access.js';
import { formatMoney } from '../shared/llm.js';
import { peopleIn, plain, promptFor, talkParts, threadPlace, type Persona, type PromptParts, type Said, type Story } from './context.js';

export const saidOf = (m: typeof aiMessage.$inferSelect): Said => ({ id: m.id, kind: m.kind, assistantId: m.assistantId, userId: m.userId, promptId: m.promptId, asLead: m.asLead, text: m.text, focus: m.focusCueId, removed: !!m.removedAt, at: m.createdAt.getTime(), suggestions: m.suggestions });

const count = (n: number) => n.toLocaleString('en-US'), MIXED = 'Removed assistants';
export interface TalkCosts { /** By message: what its answer took. */ lines: Map<string, string>; /** Per assistant and in total, everything that was paid in the talk: removed answers and earlier tries too. */ table?: string }
/** What the answers of a talk took so far. Copies from another talk are counted only there. */
export async function costsOf(q: Q, threadId: string, place: 'thread' | 'chat' = 'thread'): Promise<TalkCosts> {
  const runs = await q.select({ m: aiRun.messageId, a: aiRun.assistantId, n: assistant.nickname, i: aiRun.input, c: aiRun.cached, w: aiRun.cacheWrite, o: aiRun.output, cost: aiRun.cost, guessed: aiRun.guessed })
    .from(aiRun).innerJoin(aiMessage, eq(aiMessage.id, aiRun.messageId)).leftJoin(assistant, eq(assistant.id, aiRun.assistantId))
    .where(and(eq(aiMessage.threadId, threadId), isNotNull(aiRun.cost))).orderBy(asc(aiRun.createdAt), asc(aiRun.id));
  if (!runs.length) return { lines: new Map() };
  const lines = new Map<string, string>(), each = new Map<string | null, { name: string; read: number; written: number; cost: number }>(), all = { read: 0, written: 0, cost: 0 };
  for (const r of runs) {
    const read = (r.i ?? 0) + (r.c ?? 0) + (r.w ?? 0), written = r.o ?? 0, cost = r.cost!;
    lines.set(r.m!, `(Tokens: ${r.guessed ? 'about ' : ''}${count(read)} in, ${count(written)} out; ${formatMoney(cost, 'USD')})`);
    const row = each.get(r.a) ?? { name: r.n ? plain(r.n).replace(/\|/g, '/') : MIXED, read: 0, written: 0, cost: 0 };
    each.set(r.a, row);
    for (const x of [row, all]) { x.read += read; x.written += written; x.cost += cost; }
  }
  const line = (name: string, x: typeof all) => `| ${name} | ${count(x.read)} | ${count(x.written)} | ${formatMoney(x.cost, 'USD').replace('$', '')} |`;
  return { lines, table: ['# Costs', '| Assistant | Tokens In | Tokens Out | $ |', '|---|---|---|---|', ...[...each.values()].map((x) => line(x.name, x)), line(`Total for the ${place}`, all)].join('\n') };
}
const priced = (said: Said[], costs?: TalkCosts): Said[] => (costs?.lines.size ? said.map((s) => (costs.lines.has(s.id) ? { ...s, cost: costs.lines.get(s.id)! } : s)) : said);

/** What is sent for a prompt in a shared thread; only `who` differs between its assistants. */
export async function sharedPrompt(q: Q, story: Story, thread: typeof aiThread.$inferSelect, who: Persona & { id: string }, context: AssistantContext, o: { general: string; promptId: string; asLead: boolean; extra?: Said; /** Whoever asks may not see prices: the assistant is not told any. */ hideCosts?: boolean }, draft?: { team: string[]; cues: string[]; said: Said[] }): Promise<PromptParts> {
  // A draft: a thread about to be started, for its estimate.
  const written = draft?.said ?? (await q.select().from(aiMessage).where(eq(aiMessage.threadId, thread.id)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id))).map(saidOf);
  const costs = draft || o.hideCosts ? undefined : await costsOf(q, thread.id), said = priced(o.extra ? [...written, o.extra] : written, costs);
  const team = draft?.team ?? (await q.select({ id: aiThreadAssistant.assistantId }).from(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, thread.id)).orderBy(asc(aiThreadAssistant.assistantId))).map((r) => r.id);
  const names = [...new Set([...team, who.id, ...said.map((s) => s.assistantId).filter((x): x is string => !!x)])];
  const nicknames = new Map((await q.select({ id: assistant.id, n: assistant.nickname }).from(assistant).where(inArray(assistant.id, names))).map((r) => [r.id, r.n]));
  const cues = draft?.cues ?? (await q.select({ id: aiThreadCue.cueId }).from(aiThreadCue).where(eq(aiThreadCue.threadId, thread.id)).orderBy(asc(aiThreadCue.cueId))).map((r) => r.id);
  return promptFor(story, withCues(story, context, cues), who, {
    general: o.general, place: threadPlace(story, { title: thread.title, prompt: thread.prompt, lead: thread.leadId, nicknames, team, cues }), about: cues, asLead: o.asLead, costs: costs?.table,
    focus: said.find((s) => s.id === o.promptId)?.focus, talk: talkParts(said, o.promptId, o.asLead, await roleLabels(q, thread, said), nicknames, story.refs),
  });
}

/** What is sent for a prompt in a private chat. */
export function privatePrompt(story: Story, who: Persona & { id: string }, context: AssistantContext, said: Said[], o: { general: string; promptId: string; costs?: TalkCosts }): PromptParts {
  return promptFor(story, context, who, { general: o.general, costs: o.costs?.table, focus: said.find((s) => s.id === o.promptId)?.focus,
    talk: talkParts(priced(said, o.costs), o.promptId, false, new Map(peopleIn(said).map((id) => [id, 'The person'])), new Map([[who.id, who.nickname]]), story.refs) });
}

/** The scenes of the thread's cues are read whatever else is chosen. */
function withCues(story: Story, c: AssistantContext, cues: string[]): AssistantContext {
  if (c.script || !cues.length) return c;
  const set = new Set(cues), have = new Set(c.parts.map((p) => p.id)), parts = [...c.parts];
  for (const ch of story.chapters) for (const sg of ch.segments) for (const s of sg.scenes) if (!have.has(s.id) && s.cues.some((x) => set.has(x.id))) parts.push({ kind: 'scene', id: s.id });
  return { ...c, parts };
}

const ROLE: Record<string, string> = { author: 'Author', editor: 'Editor', translator: 'Translator', reviewer: 'Reviewer', voice_actor: 'Voice actor', reader: 'Viewer' };
/** People appear to the providers by role and number, in the order they first wrote; never by name. */
async function roleLabels(q: Q, thread: typeof aiThread.$inferSelect, said: Said[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(), seen = new Map<string, number>();
  for (const id of peopleIn(said)) {
    const role = await accessTo(q, id, thread.projectId, { edition: thread.editionId! }).then((a) => ROLE[a.role] ?? 'Member', () => 'Former member');
    const n = (seen.get(role) ?? 0) + 1;
    seen.set(role, n);
    out.set(id, `${role} ${n}`);
  }
  return out;
}
