import { REVIEW_LABEL } from '../../src/shared/review.ts';
import type { Cue } from './types.ts';
import { Dialog } from './ui.tsx';

/** The cues of a scene that still have a review flag. */
export const flaggedCues = (cues: readonly Cue[]) => cues.filter((c) => c.review);

/** Before a scene is exported with points still to review: lists them and asks whether to go on. */
export function ReviewExportDialog({ cues, onGo, onClose }: { cues: readonly Cue[]; onGo: () => void; onClose: () => void }) {
  const flagged = flaggedCues(cues);
  return (
    <Dialog title="Export anyway?" onClose={onClose}>
      <p>Are you sure? There are points to review in this scene:</p>
      <ul className="review-list">{flagged.map((c) => (
        <li key={c.id}><b className={'review-tag r-' + c.review}>{REVIEW_LABEL[c.review!]}</b> {c.text.replace(/\s+/g, ' ').trim().slice(0, 80) || '(no text)'}</li>))}</ul>
      <div className="row end"><button onClick={onClose}>Cancel</button><button className="primary" autoFocus onClick={() => { onClose(); onGo(); }}>Export</button></div>
    </Dialog>
  );
}
