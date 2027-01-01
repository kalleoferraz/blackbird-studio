import { and, eq, gte, lt, sql } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiRun, assistant, edition, membership, user } from '../db/schema.js';
import { getUserSetting, putUserSetting } from '../settings/settings.js';
import type { CostView } from '../shared/costs.js';
import type { Currency } from '../shared/llm.js';
import { projectOwner } from './owner.js';
import { limitsOf, monthRange, type Limits } from './prompts.js';

/** What the AI assistants cost the person whose accounts pay (Bible, decision log 2026-12-25 and 2027-01-01). */

export interface UsageRow { projectId: string | null; project: string | null; userId: string | null; member: string | null; assistantId: string | null; assistant: string | null; model: string; currency: Currency; prompts: number; cost: number; read: number; written: number }
export interface UsageView { month: string; rows: UsageRow[]; spent: Limits; limits: Limits }
/** One project's costs: in the month, by who asked, assistant and model, and since the beginning. */
export interface ProjectCosts { month: string; rows: UsageRow[]; spent: Limits; total: Limits }
/** For Account settings: in the month and since the beginning, over all projects. */
export interface SpendingView { month: string; spent: Limits; total: Limits; limits: Limits }

const paid = (payerId: string, month?: string, projectId?: string) => {
  const range = month === undefined ? null : monthRange(month);
  return and(eq(aiRun.payerId, payerId), projectId ? eq(aiRun.projectId, projectId) : undefined, range ? gte(aiRun.createdAt, range.from) : undefined, range ? lt(aiRun.createdAt, range.to) : undefined, sql`${aiRun.cost} IS NOT NULL`);
};

/** The sum per currency; without `month`, since the beginning. */
export async function costsOf(q: Q, payerId: string, month?: string, projectId?: string): Promise<Limits> {
  const rows = await q.select({ c: aiRun.currency, s: sql<string>`SUM(${aiRun.cost})` }).from(aiRun).where(paid(payerId, month, projectId)).groupBy(aiRun.currency);
  return Object.fromEntries(rows.filter((r) => r.c).map((r) => [r.c!, Number(r.s)]));
}

/** Who asked, which assistant and where; never what was said, nor whether it was said in private. */
export async function usageRows(q: Q, payerId: string, month: string, projectId?: string): Promise<UsageRow[]> {
  const rows = await q.select({ projectId: aiRun.projectId, project: edition.title, userId: aiRun.userId, member: user.displayName, assistantId: aiRun.assistantId, assistant: assistant.nickname, model: aiRun.model, currency: aiRun.currency,
    prompts: sql<string>`COUNT(*)`, cost: sql<string>`SUM(${aiRun.cost})`, read: sql<string>`SUM(COALESCE(${aiRun.input}, 0) + COALESCE(${aiRun.cached}, 0) + COALESCE(${aiRun.cacheWrite}, 0))`, written: sql<string>`SUM(COALESCE(${aiRun.output}, 0))` })
    .from(aiRun).leftJoin(user, eq(user.id, aiRun.userId)).leftJoin(assistant, eq(assistant.id, aiRun.assistantId)).leftJoin(edition, and(eq(edition.projectId, aiRun.projectId), eq(edition.isOriginal, true)))
    .where(paid(payerId, month, projectId))
    .groupBy(aiRun.projectId, edition.title, aiRun.userId, user.displayName, aiRun.assistantId, assistant.nickname, aiRun.model, aiRun.currency);
  return rows.map((r) => ({ ...r, currency: r.currency as Currency, prompts: Number(r.prompts), cost: Number(r.cost), read: Number(r.read), written: Number(r.written) }));
}

/** Whether the person wants to see prices, wherever a project leaves it to them (`user_setting`). */
const SHOW_COSTS = 'COSTS_IN_PROJECTS';
export const wantsCosts = async (q: Q, userId: string): Promise<boolean> => (await getUserSetting(q, userId, SHOW_COSTS)) === '1';
export const setWantsCosts = (q: Q, userId: string, on: boolean): Promise<void> => putUserSetting(q, userId, SHOW_COSTS, on ? '1' : null);

/** What was set for the member in this project. The owner pays, so nobody can hide prices from them. */
export async function costViewOf(q: Q, userId: string, projectId: string): Promise<CostView> {
  const row = (await q.select({ v: membership.costs }).from(membership).where(and(eq(membership.userId, userId), eq(membership.projectId, projectId))).limit(1))[0];
  return !row || row.v === 'wanted' || (await projectOwner(q, projectId)) === userId ? 'wanted' : row.v;
}
/** Hidden by the project: then no amount leaves the server. A member's own wish only concerns what the browser shows. */
export const costsHidden = async (q: Q, userId: string, projectId: string): Promise<boolean> => (await costViewOf(q, userId, projectId)) === 'hide';

export async function spendingOf(q: Q, userId: string, wanted?: unknown): Promise<SpendingView> {
  const { month } = monthRange(wanted);
  return { month, spent: await costsOf(q, userId, month), total: await costsOf(q, userId), limits: await limitsOf(q, userId) };
}
