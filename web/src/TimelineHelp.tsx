import { tr } from './i18n.ts';
import { useId, useRef, useState } from 'react';
import { Dialog } from './ui.tsx';

/** One line of the help: the keys or gestures (each in its own box), and what they do. */
type Line = [string[], string];
export type Section = [string, Line[]];
/** What the keys do in every part of the page. A browser's tab keeps Ctrl+Tab for itself; the installed app lets it through. */
export const PAGE: Section = [tr('Whole page'), [
  [['Option+Tab', 'Alt+Q'], tr('Next panel, on a Mac and elsewhere (with Shift: the one before)')],
  [['Ctrl+Tab'], tr('Next panel, in the installed app (with Shift: the one before)')],
  [['Ctrl/Cmd+Z'], tr('Undo')],
  [['Ctrl+Y', 'Shift+Ctrl/Cmd+Z'], tr('Redo')],
  [['Ctrl+?'], tr('This list, for the panel in use')],
]];
export const TIMELINE: Section[] = [
  [tr('Cues'), [
    [[tr('Drag')], tr('Move a cue; it is drawn to other cues and the playhead (with Ctrl: no magnet)')],
    [['Shift'], tr('Select several')],
    [[tr('Drag right edge')], tr('Resize; the edge is drawn to the playhead (with Ctrl: no magnet)')],
    [[',', '.'], tr('Move the selected cue by 0.1 s (with Shift: 1 s)')],
    [['I', 'O'], tr('Trim its start or its end to the playhead')],
    [['C'], tr('Split the cue expanded for automation at the playhead')],
    [['Backspace', 'Delete'], tr('Delete the selected cue')],
    [['Enter'], tr('Audio settings of the selected cue')],
    [['R', 'Ctrl+R'], tr('Record a take for it')],
  ]],
  [tr('Level'), [
    [['Ctrl+↑', 'Ctrl+↓'], tr('Level of the cue up or down')],
    [['Ctrl+Shift+↑', 'Ctrl+Shift+↓'], tr('A level point at the playhead')],
  ]],
  [tr('Lanes'), [
    [['Ctrl+B'], tr('Balance')],
    [['Ctrl+C'], tr('Compression')],
    [['Ctrl+L'], tr('Lane level')],
    [['M', 'Ctrl+M'], tr('Mute the lane, or the cue')],
    [['S', 'Ctrl+S'], tr('Solo the lane')],
  ]],
  [tr('Moving around'), [
    [['←', '→'], tr('1 s (with Shift: 10 s)')],
    [['Page Up', 'Page Down'], tr('One window')],
    [['↑', '↓', 'Tab'], tr('To another lane; there ← → go from cue to cue, Esc ends it')],
  ]],
  [tr('Wheel and zoom'), [
    [[tr('Wheel')], tr('Along the timeline')],
    [['Alt+Wheel'], tr('Through the lanes')],
    [['Ctrl/Cmd+Wheel'], tr('Zoom around the playhead, or at the pointer when the playhead is out of view')],
    [['Ctrl/Cmd +', 'Ctrl/Cmd −'], tr('Zoom in or out')],
    [['Ctrl/Cmd+0'], tr('Fit the scene')],
  ]],
  PAGE,
];

export const SCRIPT: Section[] = [
  [tr('Cue under the playhead'), [
    [['Enter'], tr('Edit text')],
    [['N'], tr('Add cue below')],
    [['Shift+N'], tr('Add cue above')],
    [['Alt+↑', 'Alt+↓'], tr('Move it up or down, also into the scene beside')],
    [['T', 'Shift+T'], tr('Next or previous take')],
    [['R', 'Ctrl+R'], tr('Record a take for it')],
    [['G'], tr('Generate audio…')],
    [['M', 'Ctrl+M'], tr('Mute or unmute its audio')],
  ]],
  [tr('On the titles and their buttons'), [
    [['↑', '↓', '←', '→'], tr('From one to the other; down from the last, to the first cue')],
    [['Enter', 'Space'], tr('Write at the end of the title, or press the button')],
    [[tr('Any character')], tr('Replaces the title')],
    [['Esc'], tr('Back to the script; while writing, the title stays as it was')],
  ]],
  [tr('While writing'), [
    [['Ctrl/Cmd+Enter'], tr('Save, and go on to the next cue')],
    [['Esc'], tr('Close without saving')],
    [['Tab'], tr('Next view; the text stays open')],
  ]],
  [tr('Moving around'), [
    [['↓', '→'], tr('Next cue')],
    [['↑', '←'], tr('Previous cue')],
    [['Shift+←', 'Shift+→'], tr('Previous or next scene')],
    [['Page Up', 'Page Down'], tr('The same; above the first scene are the titles')],
    [['Home'], tr('To the titles above the script')],
    [['Alt+←', 'Alt+→'], tr('Previous or next segment')],
    [['Tab', 'Shift+Tab'], tr('Next or previous open script or document')],
    [['Space'], tr('Play or pause')],
  ]],
  [tr('Mouse'), [
    [[tr('Click')], tr('Put the playhead on the cue')],
    [[tr('Double-click')], tr('Edit text')],
    [[tr('Drag')], tr('Move the cue')],
    [[tr('Drag a character')], tr('Onto a cue: it becomes its speaker')],
  ]],
  PAGE,
];

export const ASSISTANTS: Section[] = [
  [tr('Threads'), [
    [['↑', '↓'], tr('Previous or next thread')],
    [['Enter'], tr('Open the thread')],
    [['Tab', 'Shift+Tab'], tr('Round the search and the buttons, and back to the list')],
    [['Tab'], tr('In the menu of assistants: from the names to the counters, where Enter sorts')],
  ]],
  [tr('In a thread or a chat'), [
    [['↑', '↓'], tr('Previous or next message or suggestion')],
    [['→', '←'], tr('Open or close the suggestions of a message, or one of them')],
    [['Enter'], tr('Go to the cue it names')],
    [['L'], tr('Like the answer, or take it back')],
    [['A'], tr('Accept the suggestion; again: take it back')],
    [['X'], tr('Reject the suggestion (a reason if you like, then Enter); again: take it back')],
    [['Tab', 'Shift+Tab'], tr('To who answers, their names, the message field, the options under it, and back')],
    [['←', '→'], tr('Along the names above the field, or the options under it')],
    [['Esc', 'Backspace'], tr('Back to the list; what you were writing stays')],
    [['↑', '↓', '→', '←'], tr('In the tree of what is read: through its rows, and open or close them; Space ticks')],
  ]],
  [tr('While writing'), [
    [['Enter'], tr('Send')],
    [['Shift+Enter'], tr('New line')],
  ]],
  [tr('Mouse'), [
    [[tr('Click')], tr('On a suggestion: shows it whole and goes to its cue')],
    [[tr('Click')], tr('On a part named in a message: goes there')],
  ]],
  PAGE,
];

export const AUDIO: Section[] = [
  [tr('Sliders'), [
    [['−', '+'], tr('One step; hold to repeat')],
    [['←', '→'], tr('One step, while the slider has the focus')],
    [['↺'], tr('Back to the normal value; asks first about an envelope')],
  ]],
  [tr('Envelope on the cue'), [
    [[tr('Curve icon')], tr("Show that setting's envelope on the cue")],
    [[tr('Double-click')], tr('On the cue: add a point; on a point: remove it')],
    [[tr('Drag')], tr('Move a point')],
    [[tr('Click')], tr('Move the playhead')],
  ]],
  [tr('Cue'), [
    [['C'], tr('Split it at the playhead')],
    [['Esc'], tr('Close the audio settings')],
  ]],
  PAGE,
];

/** The info button in the timeline's head, and the reference it opens. */
export const TimelineHelp = () => <Help title={tr('Timeline: shortcuts and tips')} tip={tr('Click here to learn shortcuts and how to use the timeline')} sections={TIMELINE} />;
/** The same for the script, at its top right corner. */
export const ScriptHelp = () => <Help title={tr('Script: shortcuts and tips')} tip={tr('Click here to learn shortcuts and how to use the script')} sections={SCRIPT} />;
/** The same for the assistants, in the head of their panel. */
export const AssistantsHelp = () => <Help title={tr('Assistants: shortcuts and tips')} tip={tr('Click here to learn shortcuts and how to use the assistants')} sections={ASSISTANTS} />;
/** The same for a cue's audio settings, in the panel's head. */
export const AudioHelp = () => <Help title={tr('Audio settings: shortcuts and tips')} tip={tr('Click here to learn shortcuts and how to edit the envelope')} sections={AUDIO} />;

function Help({ title, tip, sections }: { title: string; tip: string; sections: Section[] }) {
  const [open, setOpen] = useState(false);
  const tipId = useId(), button = useRef<HTMLButtonElement>(null);
  return <>
    <span className="tl-help-wrap">
    <button ref={button} type="button" className="tl-help" aria-describedby={tipId} aria-label={tr('Shortcuts and tips')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4" /><circle cx="8" cy="4.9" r=".5" fill="currentColor" /></svg>
    </button>
    <span className="tl-ap-tip" id={tipId} role="tooltip">{tip}</span>
    </span>
    {open && <Sheet title={title} sections={sections} onClose={() => { setOpen(false); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); }} />}
  </>;
}

/** The reference itself. */
export function Sheet({ title, sections, onClose }: { title: string; sections: Section[]; onClose: () => void }) {
  return (
      <Dialog title={title} onClose={onClose}>
        <div className="help-body" tabIndex={0}>
          <div className="help-cols">
            {sections.map(([title, lines]) => (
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
        <div className="row end"><button type="button" autoFocus onClick={onClose}>{tr('Close')}</button></div>
      </Dialog>);
}
