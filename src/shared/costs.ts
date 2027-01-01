/**
 * Who sees prices in a project (Bible, decision log 2027-01-01). `wanted`: as the member chose in Account settings.
 * `hide` and `show` go before that choice. Its owner, who pays, always decides alone.
 */
export const COST_VIEWS = ['hide', 'wanted', 'show'] as const;
export type CostView = (typeof COST_VIEWS)[number];
export const isCostView = (v: unknown): v is CostView => (COST_VIEWS as readonly unknown[]).includes(v);
export const seesCosts = (here: CostView | undefined, wants: boolean): boolean => here === 'show' || (here !== 'hide' && wants);
