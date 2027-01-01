// What generating audio will about cost: the coin beside the button, and its breakdown (Bible, decision log 2026-12-26).
import { useCosts } from './costs.tsx';
import { useEffect, useState } from 'react';
import { formatMoney } from '../../src/shared/llm.ts';
import { VOICE_PRICED, type VoicePrices, type VoiceCost, type VoiceRates } from '../../src/shared/voice-cost.ts';
import { Coin } from './aiParts.tsx';
import { api } from './api.ts';
import { openProject } from './voiceStatus.ts';

const NAMES: Record<string, string> = { ...Object.fromEntries(VOICE_PRICED.map((p) => [p.key, p.name])),
  eleven_text_to_sound_v3: 'Sound effects v3', eleven_text_to_sound_v2: 'Sound effects v2', music_v2_5: 'Eleven Music', eleven_multilingual_sts_v2: 'Voice changer' };

export interface VoiceCosts { model: string; rates: VoiceRates; prices: VoicePrices }
/** The project's speech model and what its takes cost so far; null until read, and offline. */
export function useVoiceCosts(): VoiceCosts | null {
  const [c, setC] = useState<VoiceCosts | null>(null);
  useEffect(() => { const id = openProject(); if (id) void api<VoiceCosts>('GET', `/api/projects/${id}/voices/costs`).then(setC, () => undefined); }, []);
  return c;
}

const pair = ([a, b]: [number, number], f: (n: number) => string) => [f(a), f(b)] as const;
export function VoiceCoin({ cost, note }: { cost: VoiceCost | null; note?: string }) {
  if (!useCosts() || !cost?.rows.length) return null;
  const range = cost.rows.some((r) => r.amount[0] !== r.amount[1]), whole = (n: number) => Math.round(n).toLocaleString('en-US');
  const money = (n: number) => formatMoney(n, 'USD'), secs = (n: number) => `${Number(n.toFixed(1)).toLocaleString('en-US')} s`;
  const cells = (l: readonly [string, string], side?: readonly [string, string]) => (range ? [0, 1] as const : [0] as const).map((k) => <td key={k}>{side && <span className="muted">{side[k]} </span>}{l[k]}</td>);
  return (
    <Coin label={cost.total ? `Estimated cost: ${range ? pair(cost.total, money).join(' to ') : money(cost.total[0])}` : 'Estimated cost: no price known'}>
      <table><thead><tr><th>Estimated cost</th>{range ? <><td>At least</td><td>At most</td></> : <td />}</tr></thead>
        <tbody><tr className="model"><th colSpan={3}>{NAMES[cost.model] ?? cost.model}</th></tr>
          {cost.rows.map((r) => <tr key={r.label}><th>{r.label}</th>{cells(r.cost ? pair(r.cost, money) : ['', ''], pair(r.amount, r.unit === 'seconds' ? secs : (n) => `${whole(n)} characters`))}</tr>)}
          <tr className="total"><th>Price</th>{cost.total ? cells(pair(cost.total, money)) : <td colSpan={2} className="muted">not known for this model</td>}</tr>
          <tr><th>Credits</th>{cost.credits ? cells(pair(cost.credits, (n) => `about ${whole(n)}`)) : <td colSpan={2} className="muted">not known yet</td>}</tr></tbody>
      </table>
      <div className="muted ai-estimate-note"><span><b>Price:</b> set in Integrations, without taxes.</span> <span><b>Credits:</b> {cost.credits ? `measured on ${cost.takes === 1 ? 'your last take' : `your last ${cost.takes} takes`}.` : 'known after the first take.'}</span>
        {range && <span><b>Range:</b> the model chooses the length.</span>}{note && <span>{note}</span>}</div>
    </Coin>);
}
