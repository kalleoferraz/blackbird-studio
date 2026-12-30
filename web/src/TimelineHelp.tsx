import { useState } from 'react';
import { Dialog } from './ui.tsx';

/** One line of the help: the keys or gestures (each in its own box), and what they do. */
type Line = [string[], string];
const SECTIONS: [string, Line[]][] = [
  ['Cues', [
    [['Drag'], 'Move a cue; it is drawn to other cues and the playhead (with Ctrl: no magnet)'],
    [['Shift'], 'Select several'],
    [['Drag right edge'], 'Resize; the edge is drawn to the playhead (with Ctrl: no magnet)'],
    [['C'], 'Split the cue expanded for automation at the playhead'],
    [['Backspace', 'Delete'], 'Delete the selected cue'],
    [['Enter'], 'Audio settings of the selected cue'],
    [['R', 'Ctrl+R'], 'Record a take for it'],
  ]],
  ['Level', [
    [['Ctrl+↑', 'Ctrl+↓'], 'Level of the cue up or down'],
    [['Ctrl+Shift+↑', 'Ctrl+Shift+↓'], 'A level point at the playhead'],
  ]],
  ['Lanes', [
    [['Ctrl+B'], 'Balance'],
    [['Ctrl+C'], 'Compression'],
    [['Ctrl+L'], 'Lane level'],
    [['M', 'Ctrl+M'], 'Mute the lane, or the cue'],
    [['S', 'Ctrl+S'], 'Solo the lane'],
  ]],
  ['Moving around', [
    [['←', '→'], '1 s (with Shift: 10 s)'],
    [['Page Up', 'Page Down'], 'One window'],
    [['↑', '↓', 'Tab'], 'To another lane; there ← → go from cue to cue, Esc ends it'],
  ]],
  ['Wheel and zoom', [
    [['Wheel'], 'Along the timeline'],
    [['Alt+Wheel'], 'Through the lanes'],
    [['Ctrl/Cmd+Wheel'], 'Zoom around the playhead, or at the pointer when the playhead is out of view'],
    [['Ctrl/Cmd +', 'Ctrl/Cmd −'], 'Zoom in or out'],
    [['Ctrl/Cmd+0'], 'Fit the scene'],
  ]],
];

/** The info button in the timeline's head, and the reference it opens. */
export function TimelineHelp() {
  const [open, setOpen] = useState(false);
  return <>
    <span className="tl-help-wrap">
    <button type="button" className="tl-help" aria-describedby="tl-help-tip" aria-label="Shortcuts and tips" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4" /><circle cx="8" cy="4.9" r=".5" fill="currentColor" /></svg>
    </button>
    <span className="tl-ap-tip" id="tl-help-tip" role="tooltip">Click here to learn shortcuts and how to use the timeline</span>
    </span>
    {open && (
      <Dialog title="Timeline: shortcuts and tips" onClose={() => setOpen(false)}>
        <div className="help-body" tabIndex={0}>
          <div className="help-cols">
            {SECTIONS.map(([title, lines]) => (
              <section key={title}>
                <h3>{title}</h3>
                <dl>
                  {lines.map(([keys, does]) => [
                    <dt key={does + 'k'}>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt>,
                    <dd key={does}>{does}</dd>,
                  ])}
                </dl>
              </section>
            ))}
          </div>
        </div>
        <div className="row end"><button type="button" autoFocus onClick={() => setOpen(false)}>Close</button></div>
      </Dialog>
    )}
  </>;
}
