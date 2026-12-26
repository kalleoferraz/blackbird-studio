import { asc, eq, inArray } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiMessage, aiThread, aiThreadAssistant, aiThreadCue, assistant, type AssistantContext } from '../db/schema.js';
import { accessTo } from '../server/access.js';
import { peopleIn, promptFor, talkParts, threadPlace, type Persona, type PromptParts, type Said, type Story } from './context.js';

export const saidOf = (m: typeof aiMessage.$inferSelect): Said => ({ id: m.id, kind: m.kind, assistantId: m.assistantId, userId: m.userId, promptId: m.promptId, asLead: m.asLead, text: m.text, focus: m.focusCueId, removed: !!m.removedAt, at: m.createdAt.getTime(), suggestions: m.suggestions });

/** What is sent for a prompt in a shared thread; only `who` differs between its assistants. */
export async function sharedPrompt(q: Q, story: Story, thread: typeof aiThread.$inferSelect, who: Persona & { id: string }, context: AssistantContext, o: { general: string; promptId: string; asLead: boolean; extra?: Said }, draft?: { team: string[]; cues: string[]; said: Said[] }): Promise<PromptParts> {
  // A draft: a thread about to be started, for its estimate.
  const written = draft?.said ?? (await q.select().from(aiMessage).where(eq(aiMessage.threadId, thread.id)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id))).map(saidOf);
  const said = o.extra ? [...written, o.extra] : written;
  const team = draft?.team ?? (await q.select({ id: aiThreadAssistant.assistantId }).from(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, thread.id)).orderBy(asc(aiThreadAssistant.assistantId))).map((r) => r.id);
  const names = [...new Set([...team, who.id, ...said.map((s) => s.assistantId).filter((x): x is string => !!x)])];
  const nicknames = new Map((await q.select({ id: assistant.id, n: assistant.nickname }).from(assistant).where(inArray(assistant.id, names))).map((r) => [r.id, r.n]));
  const cues = draft?.cues ?? (await q.select({ id: aiThreadCue.cueId }).from(aiThreadCue).where(eq(aiThreadCue.threadId, thread.id)).orderBy(asc(aiThreadCue.cueId))).map((r) => r.id);
  return promptFor(story, withCues(story, context, cues), who, {
    general: o.general, place: threadPlace(story, { title: thread.title, prompt: thread.prompt, lead: thread.leadId, nicknames, team, cues }), about: cues, asLead: o.asLead,
    focus: said.find((s) => s.id === o.promptId)?.focus, talk: talkParts(said, o.promptId, o.asLead, await roleLabels(q, thread, said), nicknames, story.refs),
  });
}

/** What is sent for a prompt in a private chat. */
export function privatePrompt(story: Story, who: Persona & { id: string }, context: AssistantContext, said: Said[], o: { general: string; promptId: string }): PromptParts {
  return promptFor(story, context, who, { general: o.general, focus: said.find((s) => s.id === o.promptId)?.focus,
    talk: talkParts(said, o.promptId, false, new Map(peopleIn(said).map((id) => [id, 'The person'])), new Map([[who.id, who.nickname]]), story.refs) });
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
  const out = new Map<string, string>(), count = new Map<string, number>();
  for (const id of peopleIn(said)) {
    const role = await accessTo(q, id, thread.projectId, { edition: thread.editionId! }).then((a) => ROLE[a.role] ?? 'Member', () => 'Former member');
    const n = (count.get(role) ?? 0) + 1;
    count.set(role, n);
    out.set(id, `${role} ${n}`);
  }
  return out;
}
