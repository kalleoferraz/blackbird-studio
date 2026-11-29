import './tabs.css';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { PathBar } from './NavBar.tsx';
import { scriptPathCandidates, where } from './nav.ts';
import { plainIndex } from './format.ts';
import type { PlaybackStore } from './playback.ts';
import { canAddScript, canClose, type ScriptTab, type ViewTab, type Views } from './tabs.ts';
import type { DocGroup, Story } from './types.ts';

/** The header of the centre: a tab for each open view, and a button for another view of the script. */
export function ViewTabs({ views, story, documents, dirty, storeOf, onPick, onClose, onAdd }: {
  views: Views; story: Story; documents: DocGroup[]; dirty: ReadonlySet<string>; storeOf: (t: ScriptTab) => PlaybackStore;
  onPick: (t: ViewTab) => void; onClose: (t: ViewTab) => void; onAdd: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('.vt.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [views.active, views.tabs.length]);
  const docs = documents.flatMap((g) => g.documents);
  const addable = canAddScript(views);
  const addTitle = addable ? 'Another view of the script' : 'Two views of the script are open';
  return (
    <div className="viewtabs">
      <div className="vt-list" role="tablist" aria-label="Open views" ref={list}>
        {views.tabs.map((t) => {
          const on = t.id === views.active;
          const title = t.kind === 'doc' ? docs.find((d) => d.id === t.docId)?.title ?? 'Document' : '';
          return (
            <div key={t.id} className={'vt' + (on ? ' on' : '')} data-view={t.kind}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1 && canClose(views, t)) onClose(t); }}>
              <button type="button" role="tab" aria-selected={on} className="vt-pick" onClick={() => onPick(t)}>
                {t.kind === 'script' ? <><QuillIcon /><ScriptLabel tab={t} on={on} store={storeOf(t)} story={story} /></>
                  : <span className="vt-doc" title={title}>
                    {dirty.has(t.docId) && <span className="vt-dirty" role="img" aria-label="Unsaved changes" title="Unsaved changes">●</span>}
                    <PageIcon /><span className="vt-title">{title}</span></span>}
              </button>
              {canClose(views, t) && <button type="button" className="vt-x" aria-label="Close" title="Close" onClick={() => onClose(t)}>×</button>}
            </div>);
        })}
      </div>
      <button type="button" className="vt-add" aria-label={addTitle} title={addTitle} disabled={!addable} onClick={onAdd}><span aria-hidden="true">+</span><QuillIcon /></button>
    </div>
  );
}

/** A quill: the sign of a script view. The shaft runs to the tip, with the vane on one side, as on a real feather seen flat. */
const QuillIcon = () => (
  <svg className="vt-quill" viewBox="2 112 592 592" aria-hidden="true">
    <path d="M498 138C500 200 480 250 450 298C425 338 398 368 370 392L275 405L356 424C325 478 280 522 232 542C198 556 168 550 142 538L160 525C205 440 270 350 345 280C405 225 455 185 498 138Z" />
    <path className="vt-shaft" d="M84 682C100 636 124 576 153 515C205 400 270 315 345 245C400 196 450 158 496 133" />
  </svg>
);

/** A page with a turned corner, the sign of a document: flat like the quill, its lines cut out as the quill's split is. */
const PageIcon = () => (
  <svg className="vt-page" viewBox="0 0 24 24" aria-hidden="true">
    <path fillRule="evenodd" d="M6 2h7v5.5a1.5 1.5 0 0 0 1.5 1.5H20v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM7.5 11.5v1.6h9v-1.6zM7.5 15v1.6h9V15zM7.5 18.4V20H13v-1.600z" />
    <path d="M14.4 2.3L19.7 7.6h-4.8a.5.5 0 0 1-.5-.5z" />
  </svg>
);

/** A script view's place on the path; a view playing out of sight follows its playhead. */
function ScriptLabel({ tab, on, store, story }: { tab: ScriptTab; on: boolean; store: PlaybackStore; story: Story }) {
  const playing = useSyncExternalStore(store.subscribe, () => {
    const seg = !on && store.playing ? store.current() : null;
    return seg && store.pos ? JSON.stringify([seg.id, where(seg, store.pos).scene, seg.scenes[store.pos.scene]?.label ?? null]) : '';
  });
  const live = playing ? (JSON.parse(playing) as [string, number, string | null]) : null;
  const segmentId = live?.[0] ?? tab.segmentId;
  const at = live ? { scene: live[1], label: live[2] } : tab.at;
  const chapter = story.chapters.find((c) => c.segments.some((s) => s.id === segmentId));
  const segment = chapter?.segments.find((s) => s.id === segmentId);
  if (!chapter || !segment) return <span className="vt-title">Script</span>;
  const info = { chapterIndex: plainIndex(chapter.index), chapterTitle: chapter.title, segmentPosition: segment.position, segmentTitle: segment.title, scene: at?.scene ?? 1, sceneLabel: at?.label };
  const full = scriptPathCandidates(info);
  // Without a scene the path ends at the segment.
  const candidates = at ? full : [full[0]!.slice(0, 2), ['…', full[0]![1]!], [full[0]![1]!]];
  return (
    <span className="vt-path">
      {/* gives the tab the width of the whole path, as far as there is room */}
      <span className="vt-size" aria-hidden="true">{candidates[0]!.join(' › ')}</span>
      <PathBar candidates={candidates} label={candidates[0]!.join(' › ')} />
    </span>
  );
}
