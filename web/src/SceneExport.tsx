// The export of a scene, from its menu in the script or from the timeline: asks first when cues wait for review, then, for
// audio, shows a dialog with the progress until the download starts. It cannot be closed: mixing is expensive, and nobody
// should start it twice.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ReviewExportDialog, flaggedCues } from './ReviewExport.tsx';
import { exportScene, type ExportFormat, type ExportStep, type ScenePlace } from './sceneExport.ts';
import type { Character, Lane, Scene } from './types.ts';
import { Dialog, ProgressBar, errorText } from './ui.tsx';

/** One audio export at a time, whichever button started it. */
let running = false;

export interface SceneToExport { scene: Scene; index: number; place: ScenePlace; characters: Character[]; lanes: readonly Lane[]; refsOf?: Parameters<typeof exportScene>[6] }

/** `ask` starts an export of what `what` gives at that moment; `dialogs` is to be rendered. */
export function useSceneExport(what: () => SceneToExport, onError: (message: string) => void): { ask: (format: ExportFormat) => void; dialogs: ReactNode } {
  const [asking, setAsking] = useState<{ format: ExportFormat; it: SceneToExport } | null>(null);
  const [step, setStep] = useState<{ format: ExportFormat; title: string; now: ExportStep } | null>(null);
  const run = (format: ExportFormat, it: SceneToExport) => {
    const audio = format !== 'md'; // the text is there at once
    const show = (now: ExportStep) => setStep({ format, title: it.scene.label?.trim() || `Scene ${it.index + 1}`, now });
    if (audio) {
      if (running) return;
      running = true;
      show({ label: 'Loading the audio', done: 0 });
    }
    exportScene(format, it.scene, it.index, it.place, it.characters, it.lanes, it.refsOf, audio ? show : undefined)
      .catch((e) => onError(errorText(e)))
      .finally(() => { if (audio) { running = false; setStep(null); } });
  };
  const ask = (format: ExportFormat) => { const it = what(); if (flaggedCues(it.scene.cues).length) setAsking({ format, it }); else run(format, it); };
  return { ask, dialogs: <>
    {asking && <ReviewExportDialog cues={asking.it.scene.cues} characters={asking.it.characters} onGo={() => run(asking.format, asking.it)} onClose={() => setAsking(null)} />}
    {step && <ExportDialog title={step.title} format={step.format} step={step.now} />}
  </> };
}

function ExportDialog({ title, format, step }: { title: string; format: ExportFormat; step: ExportStep }) {
  // The focus leaves the button that started it, so Enter does not press it again.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <Dialog title={`Exporting audio (${format.toUpperCase()})`} onClose={() => undefined}>
      <div ref={ref} tabIndex={-1} className="exp-body">
        <p><b>{title}</b></p>
        <ProgressBar label={step.label} value={step.done} />
        <p className="muted small">The download starts when this is done.</p>
      </div>
    </Dialog>
  );
}
