import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq } from 'drizzle-orm';
import { withDb, inTransaction, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { llmModel, llmPrice } from '../db/schema.js';
import { openRouterModels } from '../llm/openrouter.js';
import { CURRENCIES, isLlmProvider, type Currency, type LlmProviderId, type Price, type Rates } from '../shared/llm.js';
import { checkId } from './access.js';
import { authenticate, requireAdmin } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, reqString } from './http.js';

/** AI models and their prices (Bible, decision log 2026-12-25). The admin keeps them in one table and ticks those that project owners can use; keys are the project owners'. */

type PriceRow = typeof llmPrice.$inferSelect;
export interface DatedPrice extends Price { id: string; validFrom: string }
export interface ModelView {
  id: string; provider: LlmProviderId; model: string; name: string; contextTokens: number | null; maxOutput: number | null;
  /** Whether project owners can use it: the admin's choice. */
  enabled: boolean;
  /** When its price, name or sizes last changed. */
  lastUpdate: string | null;
  /** What it costs; null when it had no price then. */
  price: DatedPrice | null;
}

function priceView(r: PriceRow): DatedPrice {
  return {
    id: r.id, validFrom: r.validFrom.toISOString(), currency: r.currency as Currency, input: r.input, cached: r.cached, cacheWrite: r.cacheWrite, output: r.output,
    longFrom: r.longFrom, long: r.longFrom === null ? null : { input: r.longInput!, cached: r.longCached, cacheWrite: r.longCacheWrite, output: r.longOutput! }, webSearch: r.webSearch,
  };
}

/** Every model with its price at `at`, by provider and name. */
export async function listModels(q: Q, at = new Date()): Promise<ModelView[]> {
  const models = await q.select().from(llmModel).orderBy(asc(llmModel.provider), asc(llmModel.name));
  const prices = await q.select().from(llmPrice).orderBy(asc(llmPrice.validFrom), asc(llmPrice.id));
  return models.map((m) => {
    const mine = prices.filter((p) => p.modelId === m.id);
    const now = mine.filter((p) => p.validFrom <= at).at(-1);
    return {
      id: m.id, provider: m.provider as LlmProviderId, model: m.model, name: m.name, contextTokens: m.contextTokens, maxOutput: m.maxOutput, enabled: m.enabled, lastUpdate: m.pricedAt?.toISOString() ?? null,
      price: now ? priceView(now) : null,
    };
  });
}

const amount = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100_000) throw badRequest('invalid_price', `The price for ${what} must be a number from 0 to 100,000.`);
  return Math.round(v * 1e6) / 1e6;
};
const orNull = (v: unknown, what: string) => (v === undefined || v === null ? null : amount(v, what));
function readRates(v: unknown, which = ''): Rates {
  const b = asBody(v);
  return { input: amount(b.input, `${which}input`), cached: orNull(b.cached, `${which}cached input`), cacheWrite: orNull(b.cacheWrite, `${which}cache writes`), output: amount(b.output, `${which}output`) };
}
export function readPrice(v: unknown): Price {
  const b = asBody(v);
  const currency = b.currency ?? 'USD';
  if (!(CURRENCIES as readonly unknown[]).includes(currency)) throw badRequest('invalid_currency');
  const long = b.longFrom !== undefined && b.longFrom !== null;
  if (long && (!Number.isInteger(b.longFrom) || (b.longFrom as number) < 1 || (b.longFrom as number) > 100_000_000)) throw badRequest('invalid_longFrom', 'The size of a long prompt must be a whole number of tokens.');
  return { currency: currency as Currency, ...readRates(b), longFrom: long ? (b.longFrom as number) : null, long: long ? readRates(b.long, 'long prompts, ') : null, webSearch: orNull(b.webSearch, 'web searches') };
}
const priceRow = (modelId: string, p: Price, validFrom: Date) => ({
  id: newUlid(), modelId, validFrom, currency: p.currency, input: p.input, cached: p.cached, cacheWrite: p.cacheWrite, output: p.output,
  longFrom: p.longFrom, longInput: p.long?.input ?? null, longCached: p.long?.cached ?? null, longCacheWrite: p.long?.cacheWrite ?? null, longOutput: p.long?.output ?? null, webSearch: p.webSearch,
});
const tokens = (v: unknown, key: string): number | null => {
  if (v === undefined || v === null) return null;
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 100_000_000) throw badRequest(`invalid_${key}`, 'A size must be a whole number of tokens.');
  return v as number;
};

const readModel = (b: Record<string, unknown>): { provider: LlmProviderId; model: string } => {
  if (!isLlmProvider(b.provider)) throw badRequest('invalid_provider');
  const model = reqString(b, 'model', 128);
  if (!/^[\w.:/@~-]+$/.test(model)) throw badRequest('invalid_model', 'The model is written as in the provider\'s documentation, for example claude-opus-5-6.');
  return { provider: b.provider, model };
};
const RATE_KEYS = ['input', 'cached', 'cacheWrite', 'output'] as const;
export function samePrice(a: Price, b: Price): boolean {
  const rates = (x: Rates | null, y: Rates | null) => (!x || !y ? !x && !y : RATE_KEYS.every((k) => x[k] === y[k]));
  return a.currency === b.currency && rates(a, b) && a.longFrom === b.longFrom && rates(a.long, b.long) && a.webSearch === b.webSearch;
}
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/**
 * Sets a model's price, unless it is this one already. There is one price per day: another change on the same day replaces
 * it, a change on another day begins a new row, so that every day keeps its price.
 */
async function setPrice(tx: Tx, modelId: string, p: Price): Promise<void> {
  const now = new Date();
  const last = (await tx.select().from(llmPrice).where(eq(llmPrice.modelId, modelId)).orderBy(desc(llmPrice.validFrom), desc(llmPrice.id)).limit(1).for('update'))[0];
  if (last && samePrice(priceView(last), p)) return;
  const { id, modelId: _, validFrom, ...values } = priceRow(modelId, p, now);
  if (last && dayOf(last.validFrom) === dayOf(now)) await tx.update(llmPrice).set(values).where(eq(llmPrice.id, last.id));
  else await tx.insert(llmPrice).values({ id, modelId, validFrom, ...values });
  await tx.update(llmModel).set({ pricedAt: now }).where(eq(llmModel.id, modelId));
}

type Fields = Pick<typeof llmModel.$inferSelect, 'name' | 'contextTokens' | 'maxOutput'>;
/** The day of the last update, when one of these values is another than before. */
const updated = (was: Fields, now: Partial<Fields>): { pricedAt?: Date } => ((Object.keys(now) as (keyof Fields)[]).some((k) => now[k] !== undefined && now[k] !== was[k]) ? { pricedAt: new Date() } : {});

export function registerModelRoutes(app: FastifyInstance): void {
  const admin = { preHandler: [authenticate(), requireAdmin], bodyLimit: 8192 };
  const idOf = (request: { params: unknown }) => checkId((request.params as { id: string }).id);
  const list = async () => ({ models: await withDb((db) => listModels(db)) });

  app.get('/api/admin/models', admin, list);

  // OpenRouter's public list with its prices, to fill in a row; `q`: part of the name.
  app.get('/api/admin/models/openrouter', admin, async (request) => {
    const words = String((request.query as { q?: string }).q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const all = await openRouterModels();
    return { models: all.filter((m) => words.every((w) => `${m.model} ${m.name}`.toLowerCase().includes(w))).slice(0, 20) };
  });

  // Whether project owners can use a model.
  app.patch('/api/admin/models/:id', admin, async (request) => {
    const id = idOf(request), enabled = asBody(request.body).enabled;
    if (typeof enabled !== 'boolean') throw badRequest('invalid_enabled');
    const [r] = await withDb((db) => db.update(llmModel).set({ enabled, updatedAt: new Date() }).where(eq(llmModel.id, id)));
    if (!r.affectedRows) throw notFound();
    return list();
  });

  /** Saves the changed rows together; changed prices begin at once. */
  app.put('/api/admin/models', { ...admin, bodyLimit: 512 * 1024 }, async (request) => {
    const b = asBody(request.body), now = new Date();
    if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 500) throw badRequest('invalid_rows');
    const rows = b.rows;
    await inTransaction(async (tx) => {
      for (const x of rows) {
        const row = asBody(x), label = String(row.name || row.model || 'New model').slice(0, 100);
        try {
          const fields = { name: reqString(row, 'name', 100), contextTokens: tokens(row.contextTokens, 'contextTokens'), maxOutput: tokens(row.maxOutput, 'maxOutput') };
          const price = readPrice(row.price);
          if (row.id === undefined) {
            const id = newUlid(), { provider, model } = readModel(row);
            if ((await tx.select({ id: llmModel.id }).from(llmModel).where(and(eq(llmModel.provider, provider), eq(llmModel.model, model))).limit(1)).length) throw new HttpError(409, 'model_exists', 'This model is already in the table.');
            await tx.insert(llmModel).values({ id, provider, model, ...fields, enabled: false, createdAt: now, updatedAt: now });
            await setPrice(tx, id, price);
          } else {
            const id = checkId(row.id);
            const was = (await tx.select().from(llmModel).where(eq(llmModel.id, id)).limit(1))[0];
            if (!was) throw notFound();
            await tx.update(llmModel).set({ ...fields, ...updated(was, fields), updatedAt: now }).where(eq(llmModel.id, id));
            await setPrice(tx, id, price);
          }
        } catch (e) { throw e instanceof HttpError ? new HttpError(e.status, e.code, `${label}: ${e.message}`) : e; }
      }
    });
    return list();
  });

  app.delete('/api/admin/models/:id', admin, async (request) => {
    const id = idOf(request);
    const [r] = await withDb((db) => db.delete(llmModel).where(and(eq(llmModel.id, id), eq(llmModel.enabled, false))));
    if (!r.affectedRows) throw new HttpError(409, 'model_available', 'Make the model unavailable before you delete it.');
    return list();
  });
}
