import { tr, trx, trd } from './i18n.ts';
import { AssistantIcon, ChevronIcon, FolderIcon, NoteIcon, PersonIcon } from './icons.tsx';
import { PanelTabs, type PanelTab } from './PanelTabs.tsx';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, assetUrl, uploadFile } from './api.ts';
import { editionParam, useEdition } from './edition.ts';
import { BinIcon, TrashPanel, useTrash } from './Trash.tsx';
import { LibraryPanel, type FileCue, type LibFocus } from './Library.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { CharacterNoteIcons, useNotes } from './notesContext.tsx';
import type { Edition, Character, LibListing, NoteFocus, NoteItem, NoteRequest, Story } from './types.ts';
import { CHARACTER_DRAG, ColourPicker, Confirm, Dialog, errorText, useLocalState, Message } from './ui.tsx';
import { nextColour } from '../../src/shared/palette.ts';
import { CastContext, Initials } from './characterArt.tsx';
import { CharacterVoice } from './CharacterVoice.tsx';
import { usePerms } from './permissions.tsx';
import { FlagIcon, FlaggedPanel } from './Flagged.tsx';
import { AssistantsPanel } from './Assistants.tsx';
import { useAi } from './aiThreads.tsx';
import { useSlide } from './useSlide.ts';

export type RightTab = 'assistants' | 'characters' | 'flagged' | 'library' | 'notes';

/** What the Characters tab is editing: null = the list; {} = a new character; {character} = that character. */
export type CharacterDialogState = null | { character?: Character; then?: (c: Character) => void };

export function CharacterEditor({ projectId, state, characters, readOnly, translateOnly, showBack, placeholder, onRemove, onClose, onSaved, onError, onAssetChanged, notes, onOpenCue }: {
  projectId: string; state: NonNullable<CharacterDialogState>; characters: Character[]; readOnly: boolean;
  /** A translator in a translated edition: only the name and description can be changed. */
  translateOnly?: boolean;
  /** A back button above the form: on a phone only (the tab header is hidden there). */
  showBack: boolean;
  /** URL of the faded stand-in image for a character without a picture. */
  placeholder: string | null;
  onRemove: (c: Character) => void;
  onClose: () => void; onSaved: (c: Character) => void; onError: (m: string) => void;
  onAssetChanged: () => void; notes: NoteItem[]; onOpenCue: (c: FileCue) => void;
}) {
  // Removing a character: authors and editors only.
  const role = usePerms().role;
  const canRemove = role === 'author' || role === 'editor';
  // An existing character opens to look at (name, description, picture); Edit switches to the fields. A new one starts in the fields.
  const [current, setCurrent] = useState<Character | undefined>(state.character);
  const [mode, setMode] = useState<'view' | 'edit'>(state.character ? 'view' : 'edit');
  const [name, setName] = useState(current?.name ?? '');
  const [colour, setColour] = useState(current?.colour ?? nextColour(characters.map((c) => c.colour)));
  const [description, setDescription] = useState(current?.description ?? '');
  const [askLanes, setAskLanes] = useState(false);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [pictureId, setPictureId] = useState<string | null>(current?.pictureAssetId ?? null);
  const [libShow, setLibShow] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const noteInfo = useNotes();
  useEffect(() => {
    if (!file) { setPreviewUrl(null); return; }
    const u = URL.createObjectURL(file);
    setPreviewUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const shownPicture = previewUrl ?? (pictureId ? assetUrl(pictureId, true) : null);
  const editingNow = mode === 'edit';
  const shownName = editingNow ? name : current?.name ?? '';
  const shownColour = editingNow ? colour : current?.colour ?? colour;
  // A character that already exists gets its picture as soon as one is chosen, so it shows in the library files below at once.
  // A new character has no folder yet: its picture is stored when it is saved.
  const choosePicture = async (f: File) => {
    if (!current) { setFile(f); return; }
    try {
      const r = await uploadFile<{ pictureAssetId: string }>('PUT', `/api/characters/${current.id}/picture?name=${encodeURIComponent(f.name)}`, f);
      const next = { ...current, pictureAssetId: r.pictureAssetId };
      setPictureId(r.pictureAssetId); setFile(null); setError(''); setCurrent(next);
      setLibShow((n) => n + 1);
      onSaved(next);
    } catch (e) { setError(errorText(e)); }
  };

  // Removing the picture only cuts the link: the file stays in the character's library folder (and can then be deleted there).
  const removePicture = async () => {
    if (!current) { setFile(null); return; }
    try {
      await api('DELETE', `/api/characters/${current.id}/picture`);
      const next = { ...current, pictureAssetId: null };
      setPictureId(null); setFile(null); setError(''); setCurrent(next);
      setLibShow((n) => n + 1);
      onSaved(next);
    } catch (e) { setError(errorText(e)); }
  };

  const startEdit = () => {
    if (!current) return;
    setName(current.name); setColour(current.colour); setDescription(current.description ?? ''); setError(''); setMode('edit');
  };
  const cancelEdit = () => {
    if (!current) { onClose(); return; }
    setFile(null); setError(''); setMode('view');
  };
  const save = async (updateLanes?: boolean) => {
    try {
      const body = translateOnly ? { name: name.trim(), description: description.trim() || null } : { name: name.trim(), colour, description: description.trim() || null };
      const saved = current
        ? await api<Character>('PATCH', `/api/characters/${current.id}${editionParam(projectId)}`, { ...body, ...(updateLanes !== undefined ? { updateLanes } : {}) })
        : await api<Character>('POST', `/api/projects/${projectId}/characters`, body);
      let result = saved;
      if (file) {
        const r = await uploadFile<{ pictureAssetId: string }>('PUT', `/api/characters/${saved.id}/picture?name=${encodeURIComponent(file.name)}`, file);
        result = { ...saved, pictureAssetId: r.pictureAssetId };
      }
      onSaved(result);
      // Made from a cue's "New character…": hand it over and go back to the script.
      if (!current && state.then) { state.then(result); onClose(); return; }
      setCurrent(result); setPictureId(result.pictureAssetId ?? null); setFile(null); setError(''); setAskLanes(false); setMode('view');
    } catch (e) { setAskLanes(false); setError(errorText(e)); onError(''); }
  };
  const colourChanged = !!current && current.colour.toLowerCase() !== colour.toLowerCase();
  if (askLanes) {
    return (
      <Dialog title={tr('Update lane colours?')} onClose={() => setAskLanes(false)}>
        <p>{tr("Change the colour of this character's lanes in all segments as well? Lanes you recoloured by hand will be reset too.")}</p>
        <div className="row end"><button onClick={() => void save(false)}>{tr('Keep lane colours')}</button><button className="primary" onClick={() => void save(true)}>{tr('Update lanes')}</button></div>
      </Dialog>);
  }
  const pictureButton = (
    <>
      <div className={'picture-wrap' + (editingNow ? ' editing' : '')}>
        <button type="button" className={'avatar xl picture-pick' + (current?.toTranslate ? ' xlate-face' : '')} style={{ borderColor: shownColour }} onClick={() => fileInput.current?.click()}
          title={shownPicture ? tr('Replace image') : tr('Choose image')}>
          {shownPicture ? <img src={shownPicture} alt="" />
            : <>{placeholder && <img className="placeholder-img" src={placeholder} alt="" />}<Initials name={shownName} colour={shownColour} /></>}
          <span className="pick-overlay">{shownPicture ? tr('Replace image') : tr('Choose image')}</span>
        </button>
        {shownPicture && <button type="button" className="picture-remove" title={tr('Remove picture')} aria-label={tr('Remove picture')} onClick={() => void removePicture()}>×</button>}
      </div>
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void choosePicture(f); e.target.value = ''; }} />
    </>);
  return (
    <div className="panel-body char-editor">
      {showBack && <button type="button" className="back-link" onClick={onClose}>{tr('← Characters')}</button>}
      {!editingNow && current ? (
        <>
          <div className="char-view">
            <div className="picture-side">{pictureButton}</div>
            <div className="char-view-text">
              <div className="char-view-name">{current.name}</div>
              {current.description && <div className={'char-view-desc' + (current.toTranslate ? ' to-translate' : '')}>{current.description}</div>}
            </div>
          </div>
          <Message text={error} onClose={() => setError('')} />
          <div className="char-notes"><CharacterNoteIcons characterId={current.id} /></div>
          {(!readOnly || translateOnly) && <div className="row char-view-actions">
            <button type="button" onClick={startEdit}>{translateOnly ? tr('Translate') : tr('Edit')}</button>
            <button type="button" onClick={() => noteInfo.add({ kind: 'character', id: current.id }, tr('character “{0}”', current.name))}>{tr('Add note')}</button>
          </div>}
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (colourChanged) setAskLanes(true); else void save(); }}>
          {!translateOnly && <div className="picture-top">{pictureButton}</div>}
          <label>{tr('Name')}<input autoFocus className={current?.toTranslate ? 'to-translate' : undefined} value={name} onChange={(e) => setName(e.target.value)} /></label>
          {!translateOnly && <><label>{tr('Default colour')}</label>
          <ColourPicker value={colour} onChange={setColour} /></>}
          <label>{tr('Description (Markdown, optional)')}<textarea rows={4} className={current?.toTranslate ? 'to-translate' : undefined} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          <Message text={error} onClose={() => setError('')} />
          <div className="row end"><button type="button" onClick={cancelEdit}>{tr('Cancel')}</button><button className="primary" disabled={!name.trim()}>{tr('Save')}</button></div>
        </form>
      )}
      {current && <CharacterVoice projectId={projectId} character={current} readOnly={readOnly} onSaved={(c) => { setCurrent(c); setLibShow((n) => n + 1); onSaved(c); }} />}
      {current?.folder
        ? <CharacterFiles folder={current.folder} title={tr('Library files')} showAlso={{ n: libShow, folder: '' }} libProps={{ projectId, readOnly, onError, onAssetChanged, notes, onOpenCue }} />
        : <div className="card lib-card"><h2 className="card-head">{tr('Library files')}</h2><p className="muted small">{tr('Save the character first, then its library folder is here.')}</p></div>}
      {current && !readOnly && canRemove && <div className="char-remove">
        <button type="button" className="danger solid" disabled={current.isNarrator} title={current.isNarrator ? tr('The Narrator cannot be removed') : undefined}
          onClick={() => onRemove(current)}>{tr('Remove Character')}</button>
      </div>}
    </div>
  );
}

export function RightPanel({ projectId, meId, characters, sceneCast, readOnly, onCharacters, onError, openDialog, editor, onCloseEditor, onEditorSaved, allCharacters, notes, story, noteFocus, noteRequest, onNotesChanged, onAssetChanged, onOpenCue, onOpenPart, onIntegrations, mobileTab, libFocus, onLibFocused, folded, onFold, edition, go, onTab }: {
  projectId: string; meId: string; characters: Character[]; readOnly: boolean;
  /** The characters speaking in the scene under the playhead, with their number of cues there; null when no scene is there. */
  sceneCast?: Map<string, number> | null;
  /** The edition shown (Bible, section 5, Editions): the Library's Edition section shows its own files. */
  edition?: Edition | null;
  onCharacters: () => void; onError: (m: string) => void;
  openDialog: (s: CharacterDialogState) => void;
  /** The character being edited in the Characters tab (null: show the list). */
  editor: CharacterDialogState; onCloseEditor: () => void; onEditorSaved: (c: Character) => void; allCharacters: Character[];
  notes: NoteItem[]; story: Story; noteFocus: NoteFocus; noteRequest: NoteRequest | null; onNotesChanged: () => void; onAssetChanged: () => void; onOpenCue: (c: FileCue) => void;
  /** A part of the script an assistant names: goes there. */
  onOpenPart: (p: { segmentId: string; cueId: string | null; stay?: boolean }) => void; onIntegrations: () => void;
  /** On a phone: the panel the menu picked. The tab header is not shown then. */
  mobileTab?: RightTab;
  /** A file to show in the Library tab. */
  libFocus: LibFocus | null; onLibFocused: () => void;
  /** A tab the keyboard goes to; n makes going twice to the same one count. */
  go?: { tab: RightTab; n: number } | null;
  /** Told which tab is open, before it is painted (not on a phone). */
  onTab?: (tab: RightTab) => void;
  /** Folded to a strip of icons; no `onFold`, no folding. */
  folded?: boolean; onFold?: (folded: boolean) => void;
}) {
  const [remove, setRemove] = useState<Character | null>(null);
  // A voice actor's own characters come first and open; the others stay in order, faded and closed.
  const perms = usePerms();
  const voiceActor = perms.role === 'voice_actor';
  const isMine = (id: string) => voiceActor && perms.characterIds.includes(id);
  const allOrdered = voiceActor ? [...characters.filter((c) => isMine(c.id)), ...characters.filter((c) => !isMine(c.id))] : characters;
  // "Show only the ones present in current scene": those with cues in it, the most cues first (the usual order breaks ties). Remembered in this browser.
  const [onlyScene, setOnlyScene] = useLocalState('rs.charsInScene', false);
  const orderedCharacters = onlyScene
    ? allOrdered.filter((c) => sceneCast?.has(c.id)).sort((a, b) => (sceneCast!.get(b.id) ?? 0) - (sceneCast!.get(a.id) ?? 0))
    : allOrdered;
  const ownEditor = !!editor?.character && isMine(editor.character.id);
  // A translator opens any character of a translated edition, to translate its name and description only.
  const translator = perms.role === 'translator' && !!edition && !edition.isOriginal;
  const editorOpen = !readOnly || ownEditor || (translator && !!editor?.character);
  const removeNotes = remove ? notes.filter((n) => !n.rootNoteId && n.target?.kind === 'character' && n.target.id === remove.id).length : 0;
  // An image called profile_placeholder in the Characters folder stands in (faded) for characters without a picture.
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const loadPlaceholder = () => {
    void api<LibListing>('GET', `/api/projects/${projectId}/library?folder=Characters`).then((l) => {
      const f = l.files.find((x) => x.kind === 'image' && x.name.replace(/\.[^.]+$/, '').toLowerCase() === 'profile_placeholder');
      setPlaceholder(f ? assetUrl(f.id, f.hasLightweight) : null);
    }).catch(() => undefined);
  };
  const [storedTab, setTab] = useLocalState<RightTab>('rs.rightTab', 'characters');
  const assists = perms.can('assistants.use'), ai = useAi();
  // A thread asked for from a cue or a note.
  useEffect(() => { if (ai.request && Date.now() - ai.request.n < 3000 && !mobileTab) { setTab('assistants'); onFold?.(false); } }, [ai.request?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const tab = mobileTab ?? (storedTab === 'assistants' && !assists ? 'characters' : storedTab);
  useLayoutEffect(() => { if (!mobileTab) onTab?.(tab); }, [tab, mobileTab]); // eslint-disable-line react-hooks/exhaustive-deps
  // Looked at again whenever the tab changes, so a placeholder uploaded in the Library shows when you come back here.
  useEffect(loadPlaceholder, [projectId, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening the editor (also from a cue's "New character…") brings the Characters tab forward.
  useEffect(() => { if (editor && !mobileTab) { setTab('characters'); onFold?.(false); } }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  // A cue's notes icon or a Library badge asks for the Notes tab.
  useEffect(() => { if (noteRequest && !mobileTab) { setTab('notes'); onFold?.(false); } }, [noteRequest?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (libFocus && !mobileTab) { setTab('library'); onFold?.(false); } }, [libFocus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (go && !mobileTab) { setTab(go.tab); onFold?.(false); } }, [go?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs: PanelTab<typeof tab>[] = [
    ...(assists ? [{ id: 'assistants' as const, name: tr('Assistants'), icon: <AssistantIcon />, mark: ai.unread > 0 && <span className="ai-new-dot" title={(ai.unread === 1 ? tr('{0} thread with something new', ai.unread) : tr('{0} threads with something new', ai.unread))} /> }] : []),
    { id: 'characters', name: tr('Characters'), icon: <PersonIcon /> }, { id: 'flagged', name: tr('Flagged'), icon: <FlagIcon /> }, { id: 'library', name: tr('Library'), icon: <FolderIcon /> }, { id: 'notes', name: tr('Notes'), icon: <NoteIcon /> }];
  return (
    <aside className={'right' + (folded ? ' folded' : '') + (tab === 'assistants' || (tab === 'characters' && !(editor && editorOpen)) ? ' fills' : '')} data-tab={tab}>
      {folded && (
        <div className="panel-strip">
          <button type="button" className="fold" aria-label={tr('Expand the right panel')} title={tr('Expand')} onClick={() => onFold?.(false)}><ChevronIcon /></button>
          {tabs.map(({ id, name, icon }) => (
            <button key={id} type="button" className={tab === id ? 'on' : ''} aria-label={name} title={name} onClick={() => { setTab(id); onFold?.(false); }}>{icon}</button>))}
        </div>)}
      <PanelTabs tabs={tabs} current={tab} onPick={(id) => { setTab(id); if (id === 'characters' && editor) onCloseEditor(); }}
        before={onFold && <button type="button" className="fold" aria-label={tr('Collapse the right panel')} title={tr('Collapse')} onClick={() => onFold(true)}><ChevronIcon right /></button>} />
      {tab === 'assistants' && !folded && <CastContext.Provider value={allCharacters}><AssistantsPanel projectId={projectId} meId={meId} story={story} edition={edition ?? null} onOpenPart={onOpenPart} onIntegrations={onIntegrations} /></CastContext.Provider>}
      {tab === 'flagged' && <FlaggedPanel projectId={projectId} editionId={edition?.id ?? null} characters={allCharacters} story={story} onOpenCue={(c) => onOpenCue(c as FileCue)} />}
      {tab === 'notes' && <NotesPanel projectId={projectId} meId={meId} readOnly={readOnly} notes={notes} story={story} focus={noteFocus}
        request={noteRequest} onChanged={onNotesChanged} onError={onError} />}
      {tab === 'library' && <LibrarySections edition={edition ?? null} characters={allCharacters} placeholder={placeholder}
        libProps={{ projectId, readOnly, onError, onAssetChanged, notes, onOpenCue }} focus={libFocus} onFocused={onLibFocused} />}
      {tab === 'characters' && editor && editorOpen && (
        <CharacterEditor key={editor.character?.id ?? 'new'} projectId={projectId} state={editor} characters={allCharacters} readOnly={readOnly && !ownEditor} translateOnly={readOnly && !ownEditor && translator}
          showBack={false} placeholder={placeholder} onRemove={setRemove} onClose={onCloseEditor} onSaved={onEditorSaved} onError={onError}
          onAssetChanged={onAssetChanged} notes={notes} onOpenCue={onOpenCue} />)}
      {tab === 'characters' && !(editor && editorOpen) && (
        <div className="char-pane"><div className="panel-body">
          {onlyScene && !orderedCharacters.length && <p className="muted small">{sceneCast ? tr('No character speaks in this scene.') : tr('Put the playhead in a scene of the open segment.')}</p>}
          <CharacterGrid order={[...orderedCharacters.map((c) => c.id), ...(readOnly ? [] : ['new'])].join()}>
            {orderedCharacters.map((c) => {
              const open = !readOnly || isMine(c.id) || translator;
              return (
              <div key={c.id} data-slide={c.id} className={'char-card' + (open ? ' clickable' : '') + (voiceActor && !isMine(c.id) ? ' not-mine' : '')} title={open ? tr('Edit character') : undefined}
                role={open ? 'button' : undefined} tabIndex={open ? 0 : undefined}
                onClick={() => open && openDialog({ character: c })}
                draggable={!readOnly}
                onDragStart={(e) => { e.dataTransfer.setData(CHARACTER_DRAG, c.id); e.dataTransfer.effectAllowed = 'copy'; }}
                onKeyDown={(e) => { if (open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDialog({ character: c }); } }}>
                <span className={'avatar tile' + (c.review === 'removed' ? ' removed-face' : c.toTranslate ? ' xlate-face' : '')} style={{ borderColor: c.colour }} title={c.review === 'removed' ? tr('Removed in the source edition') : c.toTranslate ? tr('Not translated in this edition yet') : undefined}>
                  {c.pictureAssetId ? <img src={assetUrl(c.pictureAssetId, true)} alt="" />
                    : <>{placeholder && <img className="placeholder-img" src={placeholder} alt="" />}<Initials name={c.name} colour={c.colour} /></>}
                </span>
                <div className="char-name">{c.name}</div>
                <div className="char-notes"><CharacterNoteIcons characterId={c.id} /></div>
              </div>); })}
            {!readOnly && (
              <div className="char-card clickable" data-slide="new" role="button" tabIndex={0} title={tr('Add character')} onClick={() => openDialog({})}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDialog({}); } }}>
                <span className="avatar tile new"><span className="plus">+</span></span>
                <div className="char-name">{tr('New Character')}</div>
              </div>)}
          </CharacterGrid>
        </div>
        {/* Over the list, at the bottom of the panel: always at hand, however far the list is scrolled. */}
        <label className="char-filter"><input type="checkbox" checked={onlyScene} onChange={(e) => setOnlyScene(e.target.checked)} />{' '}{tr('Show only the ones present in current scene')}</label>
        </div>)}
      {remove && <Confirm title={tr('Remove character')} danger confirmLabel={tr('Remove')} message={tr('Remove {0}?{1}', remove.name, removeNotes ? (removeNotes === 1 ? ` ${tr('Its note is deleted too.')}` : ` ${tr('Its {0} notes are deleted too.', removeNotes)}`) : '')}
        onConfirm={async () => {
          try { await api('DELETE', `/api/characters/${remove.id}${editionParam(projectId)}`); onCharacters(); if (editor) onCloseEditor(); }
          catch (e: any) { onError(e.code === 'in_use' ? tr('{0} is still used: {1}', remove.name, trd(e.message)) : errorText(e)); }
        }} onClose={() => setRemove(null)} />}
    </aside>
  );
}

/** The characters' faces in a zig-zag; they slide to their places when their order or the number of columns changes. */
function CharacterGrid({ order, children }: { order: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useSlide(ref, order);
  return <div className="char-grid" ref={ref}>{children}</div>;
}

type LibProps = Pick<Parameters<typeof LibraryPanel>[0], 'projectId' | 'readOnly' | 'onError' | 'onAssetChanged' | 'notes' | 'onOpenCue'>;

/**
 * The Library tab in three collapsible sections (Bible, section 5, Editions): Edition (the shown edition's own files:
 * the root Storyline for the original, its folder under Editions for the others), Project (the shared files) and
 * Characters (one node per character, with its picture and its name in this edition).
 */
function LibrarySections({ edition, characters, placeholder, libProps, focus, onFocused }: {
  edition: Edition | null; characters: Character[]; placeholder: string | null; libProps: LibProps; focus: LibFocus | null; onFocused: () => void;
}) {
  const [shut, setShut] = useLocalState<string[]>(`rs.libSections.${libProps.projectId}`, []);
  const trash = useTrash(libProps.projectId, !libProps.readOnly, libProps.onError);
  const sect = (id: string, title: ReactNode, body: ReactNode) => (
    <section className={'lib-section' + (shut.includes(id) ? ' shut' : '')} key={id}>
      <button type="button" className="lib-section-head" aria-expanded={!shut.includes(id)}
        onClick={() => setShut(shut.includes(id) ? shut.filter((x) => x !== id) : [...shut, id])}>
        <span className="caret" aria-hidden="true">{shut.includes(id) ? '▸' : '▾'}</span>{title}</button>
      {!shut.includes(id) && <div className="lib-section-body">{body}</div>}
    </section>);
  const edRoot = !edition || edition.isOriginal ? { path: 'Storyline', name: 'Storyline' } : { path: edition.folder ?? 'Editions', name: edition.title };
  return (
    <div className="panel-body library-sections">
      {sect('edition', <>{tr('Edition')}{edition ? <span className="muted small"> · {edition.flag} {edition.languageLabel} - {edition.title}</span> : null}</>,
        <LibraryPanel key={edRoot.path} root={edRoot} hideRoot {...libProps} />)}
      {sect('project', tr('Project'), <LibraryPanel {...libProps} focus={focus} onFocused={onFocused} hideTop={['Storyline', 'Editions', tr('Characters')]} />)}
      {sect('characters', tr('Characters'), characters.length === 0 ? <p className="muted small">{tr('No characters.')}</p> : characters.map((c) => (
        <details key={c.id} className="lib-character">
          <summary>
            {c.pictureAssetId ? <img className="lib-char-pic" src={assetUrl(c.pictureAssetId, true)} alt="" />
              : placeholder ? <img className="lib-char-pic faded" src={placeholder} alt="" /> : <span className="lib-char-pic none" style={{ background: c.colour }} />}
            <span>{c.name}</span>
          </summary>
          {c.folder && <CharacterFiles folder={c.folder} libProps={libProps} />}
        </details>)))}
      {!libProps.readOnly && sect('trash', <><BinIcon />{tr('Trash')}{trash.list && trash.list.files.length > 0 && <span className="muted small count">{trash.list.files.length}</span>}</>,
        <TrashPanel projectId={libProps.projectId} trash={trash} onRestored={libProps.onAssetChanged} />)}
    </div>
  );
}

/**
 * A character's files: the shared folder (Characters/{name}) and, in an edition other than the original, the
 * edition's own one (Editions/{folder}/Characters/{name}), shown together. Where a file goes is chosen by uploading
 * or dropping it into one or the other.
 */
function CharacterFiles({ folder, libProps, title, showAlso }: { folder: string; libProps: LibProps; title?: string; showAlso?: { n: number; folder: string } }) {
  const edition = useEdition();
  const shared = <LibraryPanel root={{ path: `Characters/${folder}`, name: folder }} hideRoot showAlso={showAlso} {...libProps}
    title={title && (!edition || edition.isOriginal) ? title : undefined} />;
  if (!edition || edition.isOriginal || !edition.folder) return shared;
  return (
    <div className={title ? 'card lib-card char-files' : 'char-files'}>
      {title && <h2 className="card-head"><span>{title}</span></h2>}
      <div className="char-files-group"><div className="muted small">{tr('Shared by every edition')}</div>{shared}</div>
      <div className="char-files-group"><div className="muted small">{trx('Only in {0} {1}{2}', <span title={edition.languageLabel}>{edition.flag}</span>, edition.nickname ? <><strong>{edition.nickname}</strong> - </> : null, edition.title)}</div>
        <LibraryPanel root={{ path: `${edition.folder}/Characters/${folder}`, name: folder }} hideRoot {...libProps} /></div>
    </div>
  );
}
