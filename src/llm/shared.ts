import { asc, eq, inArray } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiMessage, aiThread, aiThreadAssistant, aiThreadCue, assistant, type AssistantContext } from '../db/schema.js';
import { accessTo } from '../server/access.js';
import { threadPlace, threadTurns, type Crew, type Story, type ThreadSaid } from './context.js';
import type { Turn } from './types.js';

/** What one assistant is sent for a prompt in a shared thread: the thread's rules, its cues in full, and the talk with everyone's part marked. */
export async function sharedPrompt(q: Q, story: Story, thread: typeof aiThread.$inferSelect, me: string, context: AssistantContext, draft?: { team: string[]; cues: string[]; said: ThreadSaid[] }): Promise<{ context: AssistantContext; place: string; turns: (promptId: string, asLead: boolean, extra?: ThreadSaid[]) => Turn[] }> {
  // A draft: a thread about to be started, for its estimate.
  const said = draft?.said ?? (await q.select().from(aiMessage).where(eq(aiMessage.threadId, thread.id)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id)))
    .map((m): ThreadSaid => ({ id: m.id, kind: m.kind, assistantId: m.assistantId, userId: m.userId, promptId: m.promptId, asLead: m.asLead, text: m.text, focus: m.focusCueId, removed: !!m.removedAt }));
  const team = draft?.team ?? (await q.select({ id: aiThreadAssistant.assistantId }).from(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, thread.id)).orderBy(asc(aiThreadAssistant.assistantId))).map((r) => r.id);
  const names = [...new Set([...team, me, ...said.map((s) => s.assistantId).filter((x): x is string => !!x)])];
  const nicknames = new Map((await q.select({ id: assistant.id, n: assistant.nickname }).from(assistant).where(inArray(assistant.id, names))).map((r) => [r.id, r.n]));
  const cues = draft?.cues ?? (await q.select({ id: aiThreadCue.cueId }).from(aiThreadCue).where(eq(aiThreadCue.threadId, thread.id))).map((r) => r.id);
  const crew: Crew = { title: thread.title, prompt: thread.prompt, lead: thread.leadId, nicknames, team, cues };
  const people = await roleLabels(q, thread, said);
  return {
    context: withCues(story, context, cues), place: threadPlace(story, me, crew),
    turns: (promptId, asLead, extra = []) => threadTurns([...said, ...extra], me, promptId, asLead, people, crew, story.refs),
  };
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
async function roleLabels(q: Q, thread: typeof aiThread.$inferSelect, said: ThreadSaid[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(), count = new Map<string, number>();
  for (const id of new Set(said.map((s) => s.userId).filter((x): x is string => !!x))) {
    const role = await accessTo(q, id, thread.projectId, { edition: thread.editionId! }).then((a) => ROLE[a.role] ?? 'Member', () => 'Former member');
    const n = (count.get(role) ?? 0) + 1;
    count.set(role, n);
    out.set(id, `${role} ${n}`);
  }
  return out;
}
