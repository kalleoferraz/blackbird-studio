import { tr, trd } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useEffect, useState } from 'react';
import { REVIEWS, REVIEW_LABEL, type Review } from '../../src/shared/review.ts';
import { api } from './api.ts';
import { ReviewEntry, ReviewIcon } from './ReviewExport.tsx';
import type { Character, Story } from './types.ts';
import { useLocalState } from './ui.tsx';

interface FlaggedCue {
  id: string; type: 'speech' | 'sfx' | 'music'; lyrics: boolean; characterId: string | null; text: string; startMs: number; lengthMs: number;
  review: Review; reviewInfo: Record<string, unknown> | null;
  chapterId: string; chapter: string; segmentId: string; segment: string; sceneId: string; scene: number; sceneLabel: string | null;
}
interface Group<T> { key: string; title: string; cues: FlaggedCue[]; children: T[] }

/** How many flags of each nature, as small icons with counts. */
function Summary({ cues }: { cues: FlaggedCue[] }) {
  const counts = REVIEWS.map((r) => [r, cues.filter((c) => c.review === r).length] as const).filter(([, n]) => n > 0);
  return <span className="fl-sum">{counts.map(([r, n]) => <span key={r} className={'fl-count r-' + r} title={`${n} × ${trd(REVIEW_LABEL[r])}`}><ReviewIcon review={r} size={13} />{n}</span>)}</span>;
}

/**
 * The Flagged tab: every cue of the edition in use that waits for review, grouped by chapter, segment and scene,
 * each group closed with a summary of its flags until it is opened; the open ones are kept in the browser. A cue opens in the script.
 */
export function FlaggedPanel({ projectId, editionId, characters, story, onOpenCue }: { projectId: string; editionId: string | null; characters: Character[]; story: Story; onOpenCue: (c: { segmentId: string; cueId: string }) => void }) {
  const [cues, setCues] = useState<FlaggedCue[] | null>(null);
  const [openList, setOpenList] = useLocalState<string[]>(`rs.flaggedOpen.${projectId}`, []); // of all editions: the ids differ
  const open = new Set(openList);
  useEffect(() => {
    if (!editionId) return;
    let live = true;
    void api<{ cues: FlaggedCue[] }>('GET', `/api/editions/${editionId}/flagged`).then((r) => { if (live) setCues(r.cues); }).catch(() => { if (live) setCues([]); });
    return () => { live = false; };
  }, [editionId, story]);
  const toggle = (k: string) => setOpenList(open.has(k) ? openList.filter((x) => x !== k) : [...openList, k]);
  if (!cues) return <div className="panel-body"><Spinner /></div>;
  if (!cues.length) return <div className="panel-body"><p className="muted">{tr('Nothing flagged in this edition.')}</p></div>;

  const chapters: Group<Group<Group<never>>>[] = [];
  for (const c of cues) {
    let ch = chapters.find((x) => x.key === c.chapterId);
    if (!ch) { ch = { key: c.chapterId, title: c.chapter, cues: [], children: [] }; chapters.push(ch); }
    let sg = ch.children.find((x) => x.key === c.segmentId);
    if (!sg) { sg = { key: c.segmentId, title: c.segment, cues: [], children: [] }; ch.children.push(sg); }
    let sc = sg.children.find((x) => x.key === c.sceneId);
    if (!sc) { sc = { key: c.sceneId, title: tr('Scene {0}{1}', c.scene, c.sceneLabel && !/^Scene \d+$/.test(c.sceneLabel) ? ` · ${c.sceneLabel}` : ''), cues: [], children: [] }; sg.children.push(sc); }
    ch.cues.push(c); sg.cues.push(c); sc.cues.push(c);
  }
  const who = (c: FlaggedCue) => c.type === 'speech' ? characters.find((x) => x.id === c.characterId)?.name ?? tr('No character') : c.type === 'sfx' ? 'SFX' : c.lyrics ? tr('Lyrics') : tr('Music');
  const head = (g: Group<unknown>, level: number) => (
    <button type="button" className={'fl-head l' + level} aria-expanded={open.has(g.key)} onClick={() => toggle(g.key)}>
      <span className={'xl-caret' + (open.has(g.key) ? ' open' : '')} aria-hidden="true">▸</span>
      <span className="fl-title">{g.title}</span><Summary cues={g.cues} />
    </button>);
  return (
    <div className="panel-body flagged">
      {chapters.map((ch) => <div key={ch.key}>
        {head(ch, 1)}
        {open.has(ch.key) && ch.children.map((sg) => <div key={sg.key}>
          {head(sg, 2)}
          {open.has(sg.key) && sg.children.map((sc) => <div key={sc.key}>
            {head(sc, 3)}
            {open.has(sc.key) && <div className="review-table fl-list">{sc.cues.map((c) =>
              <ReviewEntry key={c.id} cue={c} who={who(c)} onOpen={() => onOpenCue({ segmentId: c.segmentId, cueId: c.id })} />)}</div>}
          </div>)}
        </div>)}
      </div>)}
    </div>);
}

export const FlagIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></svg>
);
