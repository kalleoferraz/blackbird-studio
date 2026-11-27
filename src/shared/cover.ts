/** Width to height of the cover picture on a card of the Projects list (309 x 230: a card of the full-width, three-column list). */
export const CARD_COVER_RATIO = 309 / 230;

/** The part of the cover shown in the Projects list, as fractions (0 to 1) of the picture's width and height. */
export interface CoverCrop { x: number; y: number; w: number; h: number }

/** A valid crop with only its four numbers, or null. */
export function readCoverCrop(v: unknown): CoverCrop | null {
  if (typeof v !== 'object' || v === null) return null;
  const { x, y, w, h } = v as Record<string, unknown>;
  const n = [x, y, w, h];
  if (!n.every((k): k is number => typeof k === 'number' && Number.isFinite(k))) return null;
  const [l, t, cw, ch] = n as [number, number, number, number];
  const slack = 1e-6;
  if (l < 0 || t < 0 || cw < 0.01 || ch < 0.01 || l + cw > 1 + slack || t + ch > 1 + slack) return null;
  return { x: l, y: t, w: cw, h: ch };
}
