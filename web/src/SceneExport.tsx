// The exports, from the menus of a scene, a segment, a chapter and an edition, and from the timeline: they ask first when cues
// wait for review, then, for audio, show a dialog with the progress until the file is there. One runs at a time, and the
// dialog covers the page meanwhile: mixing is expensive, and nobody should start it twice.
import { sceneTitle, tr } from './i18n.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatBytes } from './format.ts';
import { ExportIcon } from './icons.tsx';
import { ReviewExportDialog, flaggedCues } from './ReviewExport.tsx';
import { exportScene, type ExportFormat, type ExportStep, type ScenePlace } from './sceneExport.ts';
import { asksWhere, chosenFile, downloadedFile, exportAudio, loadScript, pieceName, planAudio, saveText, type AudioPlan, type ExportPiece, type FileTarget, type LoadedScript, type ScriptStep } from './scriptExport.ts';
import type { Character, Lane, Scene, Story } from './types.ts';
import { Dialog, ProgressBar, errorText, type MenuAction, type MenuItem } from './ui.tsx';

/** One audio export at a time, whichever button started it. */
let running = false;

/** The entries of an Export menu. */
export const exportItems = (ask: (format: ExportFormat) => void, noAudio = false): MenuAction[] => [
  { label: tr('Text'), hint: tr('MD'), onClick: () => ask('md') },
  { label: tr('Audio'), hint: tr('MP3'), disabled: noAudio, onClick: () => ask('mp3') },
  { label: tr('Audio'), hint: tr('WAV'), disabled: noAudio, onClick: () => ask('wav') },
];
/** "Export" in a menu, with its entries in a submenu. */
export const exportMenu = (ask: (format: ExportFormat) => void, noAudio = false): MenuItem => ({
  label: tr('Export'), icon: <ExportIcon />, sub: (close: () => void) => exportItems(ask, noAudio).map((it) => (
    <button key={String(it.hint)} type="button" className="menu-item plain" disabled={it.disabled} onClick={() => { close(); it.onClick(); }}>{it.label}<span className="menu-hint">{it.hint}</span></button>)),
});

export interface SceneToExport { scene: Scene; index: number; place: ScenePlace; characters: Character[]; lanes: readonly Lane[]; refsOf?: Parameters<typeof exportScene>[6] }

/** `ask` starts an export of what `what` gives at that moment; `dialogs` is to be rendered. */
export function useSceneExport(what: () => SceneToExport, onError: (message: string) => void): { ask: (format: ExportFormat) => void; dialogs: ReactNode } {
  const [asking, setAsking] = useState<{ format: ExportFormat; it: SceneToExport } | null>(null);
  const [step, setStep] = useState<{ format: ExportFormat; it: SceneToExport; now: ExportStep } | null>(null);
  const run = (format: ExportFormat, it: SceneToExport) => {
    const audio = format !== 'md'; // the text is there at once
    const show = (now: ExportStep) => setStep({ format, it, now });
    if (audio) {
      if (running) return;
      running = true;
      show({ label: tr('Loading the audio'), done: 0 });
    }
    exportScene(format, it.scene, it.index, it.place, it.characters, it.lanes, it.refsOf, audio ? show : undefined)
      .catch((e) => onError(errorText(e)))
      .finally(() => { if (audio) { running = false; setStep(null); } });
  };
  const ask = (format: ExportFormat) => { const it = what(); if (flaggedCues(it.scene.cues).length) setAsking({ format, it }); else run(format, it); };
  return { ask, dialogs: <>
    {asking && <ReviewExportDialog where={tr('this scene')} groups={[{ cues: asking.it.scene.cues }]} characters={asking.it.characters} onGo={() => run(asking.format, asking.it)} onClose={() => setAsking(null)} />}
    {step && <ExportDialog title={step.it.place.projectTitle} piece={`${step.it.place.chapterTitle} › ${step.it.place.segmentTitle} › ${sceneTitle(step.it.scene.label, step.it.index + 1)}`}
      format={step.format} label={step.now.label} value={step.now.done} foot={tr('The download starts when this is done.')} />}
  </> };
}

type ScriptView =
  | { k: 'reading' }
  | { k: 'review'; script: LoadedScript; answer: (go: boolean) => void }
  | { k: 'where'; plan: AudioPlan; answer: (go: boolean) => void }
  | { k: 'audio'; now: ScriptStep | null; direct: boolean };

/** The export of a segment, a chapter or a whole edition. `onShow` opens the script at a cue to review. */
export function useScriptExport({ projectId, onError, onShow }: { projectId: string; onError: (message: string) => void; onShow: (piece: ExportPiece, at: { segmentId: string; cueId: string }) => void }): { ask: (piece: ExportPiece, format: ExportFormat) => void; dialogs: ReactNode } {
  const [shown, setShown] = useState<{ piece: ExportPiece; format: ExportFormat; name: string; stop: () => void; view: ScriptView } | null>(null);
  const stopNow = useRef<() => void>(() => undefined);
  useEffect(() => () => stopNow.current(), []); // the page was left

  const run = async (piece: ExportPiece, format: ExportFormat) => {
    if (running) return;
    running = true;
    const halt = new AbortController(), { signal } = halt;
    const stop = () => halt.abort();
    stopNow.current = stop;
    let name = '';
    const show = (view: ScriptView) => setShown({ piece, format, name, stop, view });
    const question = (view: (answer: (go: boolean) => void) => ScriptView) => new Promise<boolean>((answer) => { signal.addEventListener('abort', () => answer(false)); show(view(answer)); });
    // Closing the tab would lose what is made so far.
    const leaving = (e: BeforeUnloadEvent) => e.preventDefault();
    try {
      show({ k: 'reading' });
      const script = await loadScript(projectId, piece, signal);
      signal.throwIfAborted();
      name = pieceName(piece, { chapters: script.chapters.map((c) => c.chapter) } as Story);
      if (script.chapters.some((c) => c.segments.some((s) => s.scenes.some((x) => flaggedCues(x.cues).length))) && !(await question((answer) => ({ k: 'review', script, answer })))) return;
      if (format === 'md') { saveText(piece, script); return; }
      const plan = planAudio(piece, script, format);
      if (!plan.scenes.length) throw new Error(tr('There is no audio to export here yet.'));
      let target: FileTarget | null;
      if (asksWhere(plan)) {
        // The browser opens its file window only soon after a click, and reading a long script may have taken too long.
        if (!navigator.userActivation?.isActive && !(await question((answer) => ({ k: 'where', plan, answer })))) return;
        target = await chosenFile(plan.name, format);
      } else target = downloadedFile(plan.name, format);
      if (!target) return;
      const { direct } = target;
      window.addEventListener('beforeunload', leaving);
      show({ k: 'audio', now: null, direct });
      await exportAudio(plan, format, target, (now) => { if (!signal.aborted) show({ k: 'audio', now, direct }); }, signal);
    } catch (e) { if (!signal.aborted) onError(errorText(e)); } finally {
      window.removeEventListener('beforeunload', leaving);
      running = false;
      setShown(null);
    }
  };

  const dialog = () => {
    if (!shown) return null;
    const { piece, format, view } = shown;
    if (view.k === 'review') return (
      <ReviewExportDialog where={piece.scope.kind === 'project' ? tr('this edition') : tr(`this ${piece.scope.kind}`)} characters={view.script.characters}
        groups={view.script.chapters.flatMap((c) => c.segments.map((s) => ({ title: `${c.chapter.title} › ${s.segment.title}`, segmentId: s.segment.id, cues: s.scenes.flatMap((x) => x.cues) })))}
        onShow={(segmentId, cueId) => onShow(piece, { segmentId, cueId })} onGo={() => view.answer(true)} onClose={() => view.answer(false)} />);
    const common = { title: piece.title, piece: shown.name || (piece.scope.kind === 'project' ? tr('Whole project') : ''), format, onStop: shown.stop };
    if (view.k === 'reading') return <ExportDialog {...common} label={tr('Reading the script')} value="busy" />;
    if (view.k === 'where') return (
      <ExportDialog {...common} foot={tr('The file will have about {0}, so it is written straight to your disk.', formatBytes(view.plan.bytes))}
        action={<button type="button" className="primary" autoFocus onClick={() => view.answer(true)}>{tr('Choose where to save…')}</button>} />);
    const now = view.now;
    return <ExportDialog {...common} label={now ? tr('Scene {0} of {1}: {2}', now.at, now.of, now.title) : tr('Starting')} value={now?.done ?? 0} status={now ? `${now.place} · ${now.doing}` : undefined}
      foot={view.direct ? tr('It is written to the file you chose.') : tr('The download starts when this is done.')} />;
  };
  return { ask: (piece, format) => void run(piece, format), dialogs: dialog() };
}

/** The project's name, the piece exported, a bar with the scene it is at below it. */
function ExportDialog({ title, piece, format, label, value, status, foot, action, onStop }: {
  title: string; piece: string; format: ExportFormat; label?: string; value?: number | 'busy'; status?: string; foot?: string; action?: ReactNode; onStop?: () => void;
}) {
  // The focus leaves the button that started it, so Enter does not press it again.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!ref.current?.contains(document.activeElement)) ref.current?.focus(); }, []);
  return (
    <Dialog title={format === 'md' ? tr('Exporting text') : tr('Exporting audio ({0})', format.toUpperCase())} onClose={() => undefined}>
      <div ref={ref} tabIndex={-1} className="exp-body">
        <p className="exp-what"><b>{title}</b>{piece && <span>{piece}</span>}</p>
        {value !== undefined && <ProgressBar label={label ?? ''} value={value} />}
        {status && <p className="muted small exp-at">{status}</p>}
        {foot && <p className="muted small">{foot}</p>}
        {onStop && <div className="row end"><button type="button" onClick={onStop}>{tr('Cancel')}</button>{action}</div>}
      </div>
    </Dialog>
  );
}
