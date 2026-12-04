// Flat one-colour icons, drawn in the quill's manner.
import type { ReactNode } from 'react';

/** A quill: the sign of a script view. The shaft runs to the tip, with the vane on one side, as on a real feather seen flat. */
export const QuillIcon = () => (
  <svg className="vt-quill" viewBox="2 112 592 592" aria-hidden="true">
    <path d="M498 138C500 200 480 250 450 298C425 338 398 368 370 392L275 405L356 424C325 478 280 522 232 542C198 556 168 550 142 538L160 525C205 440 270 350 345 280C405 225 455 185 498 138Z" />
    <path className="vt-shaft" d="M84 682C100 636 124 576 153 515C205 400 270 315 345 245C400 196 450 158 496 133" />
  </svg>
);

const Flat = ({ name, children }: { name: string; children: ReactNode }) => <svg className={name} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;

/** A page with a turned corner, the sign of a document; its lines are cut out as the quill's split is. */
export const PageIcon = () => (
  <Flat name="vt-page">
    <path fillRule="evenodd" d="M6 2h7v5.5a1.5 1.5 0 0 0 1.5 1.5H20v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM7.5 11.5v1.6h9v-1.6zM7.5 15v1.6h9V15zM7.5 18.4V20H13v-1.600z" />
    <path d="M14.4 2.3L19.7 7.6h-4.8a.5.5 0 0 1-.5-.5z" />
  </Flat>
);
export const PersonIcon = () => (
  <Flat name="flat-icon"><circle cx="12" cy="7.5" r="5" /><path d="M3 22c0-5 4-8 9-8s9 3 9 8z" /></Flat>
);
export const FolderIcon = () => (
  <Flat name="flat-icon"><path d="M2 6a2 2 0 0 1 2-2h5l2.500 2.500H20a2 2 0 0 1 2 2H2z" /><path d="M2 10h20v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" /></Flat>
);
export const NoteIcon = () => (
  <Flat name="flat-icon"><path fillRule="evenodd" d="M5 3h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-6 5v-5H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM7 7.400V9h10V7.400zM7 11.200v1.600h6.500v-1.600z" /></Flat>
);
/** Three columns standing side by side. */
export const ColumnsIcon = () => (
  <Flat name="flat-icon"><rect x="2" y="4" width="5.600" height="16" rx="1.200" /><rect x="9.200" y="4" width="5.600" height="16" rx="1.200" /><rect x="16.400" y="4" width="5.600" height="16" rx="1.200" /></Flat>
);
/** A chevron to the left, or to the right, on a side panel that folds. */
export const ChevronIcon = ({ right }: { right?: boolean }) => (
  <Flat name="chevron-icon"><path d={right ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} /></Flat>
);

/** An arrow going up out of a tray: the sign of exporting. Drawn in lines, as the balance icon is. */
export const ExportIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5v3A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5v-3" /><path d="M10 13V3.5" /><path d="M6.5 7L10 3.5L13.5 7" /></svg>
);

/** Arrows going apart from a line: a cut, the sign of splitting a cue. */
export const SplitIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v14" /><path d="M7.5 10H2.5M4.5 7.5L2 10l2.5 2.5" /><path d="M12.5 10h5M15.5 7.5L18 10l-2.5 2.5" /></svg>
);
/** Arrows coming together at a line: the sign of merging two cues. */
export const MergeIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v14" /><path d="M2 10h5.5M5 7.5L7.5 10 5 12.5" /><path d="M18 10h-5.5M15 7.5L12.5 10l2.5 2.5" /></svg>
);

const Eye = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
/** An open eye: the contour, a solid pupil with a glint, five lashes fanned above. Shown while a password's characters are visible. */
export const EyeOpenIcon = () => (
  <Eye>
    <path d="M2 14a11.840 11.840 0 0 1 20 0 11.840 11.840 0 0 1-20 0z" />
    <path fillRule="evenodd" fill="currentColor" stroke="none" d="M12 10.800a3.200 3.200 0 1 0 0 6.400 3.200 3.200 0 0 0 0-6.400zM10.900 12.300a.95.95 0 1 1 0 1.900.95.95 0 0 1 0-1.900z" />
    <path d="M4.500 11.200L2.800 9.150M8.200 9.200L7 6M12 8.500V5M15.800 9.200L17 6M19.500 11.200l1.700-2.050" />
  </Eye>
);
/** A closed eye: the lid curving down with five lashes below, no pupil. Shown while a password is hidden. */
export const EyeClosedIcon = () => (
  <Eye>
    <path d="M2 8a10.645 10.645 0 0 0 20 0" />
    <path d="m4 15 1.726-2.050M8.200 17l.9-3.200M12 18v-3M15.800 17l-.9-3.200M20 15l-1.726-2.050" />
  </Eye>
);
