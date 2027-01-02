// Administration, translations (Bible, decision log 2027-01-02): the interface's texts in each language, by view and panel.
// A changed English text leaves its translations to review, until they are edited or confirmed.
// Saving makes the language's file anew (src/server/locales.ts).
import { useEffect, useMemo, useState } from 'react';
import { locale, tr, trd } from './i18n.ts';
import type { TranslationsView } from '../../src/server/locales.ts';
import { APP_LOCALES, placeholders, type AppLocale } from '../../src/shared/app-locales.ts';
import { api } from './api.ts';
import { unsaved } from './App.tsx';
import { formatDateTime } from './format.ts';
import { ChooseIcon } from './icons.tsx';
import { Spinner } from './Spinner.tsx';
import { MenuButton, Message, errorText } from './ui.tsx';

const MOST = 300; // rows drawn at once
const idOf = (part: string, en: string) => `${part}\n${en}`;
/** What is wrong with a translation, if anything. */
function wrong(en: string, text: string): string {
  if (!text.trim()) return tr('A translation cannot be empty.');
  const signs = placeholders(en);
  return signs === placeholders(text) ? '' : signs ? tr('It must have these signs, as in English: {0}', signs) : tr('It has signs that the English text does not have: {0}', placeholders(text));
}

export function AdminTranslations() {
  const [lang, setLang] = useState<AppLocale>(locale);
  const [data, setData] = useState<TranslationsView | null>(null);
  const [view, setView] = useState('');
  const [find, setFind] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [onlyReview, setOnlyReview] = useState(false);
  const [fits, setFits] = useState<Record<string, true>>({}); // translations to review that were confirmed as they are, not saved yet
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    setData(null);
    void api<TranslationsView>('GET', `/api/admin/locales/${lang}`).then((d) => { if (on) { setData(d); setView((v) => v || d.panels[0]!.view); } }, (e) => { if (on) setError(errorText(e)); });
    return () => { on = false; };
  }, [lang]);

  const english = lang === 'en', filtered = onlyChanged || (onlyReview && !english);
  const count = Object.keys({ ...drafts, ...fits }).length;
  useEffect(() => {
    if (!count) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    unsaved.docs.add('translations');
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved.docs.delete('translations'); };
  }, [count > 0]);

  const views = useMemo(() => [...new Set(data?.panels.map((p) => p.view))], [data]);
  const words = find.trim().toLowerCase();
  const { shown, total } = useMemo(() => {
    let left = MOST, total = 0;
    const shown = (data?.panels ?? []).filter((p) => words || filtered || p.view === view).map((p) => {
      const rows = p.rows.filter((r) => (!words || r.english.toLowerCase().includes(words) || (drafts[idOf(p.part, r.en)] ?? r.text).toLowerCase().includes(words)) && (!filtered || (onlyChanged && (r.text !== r.built || idOf(p.part, r.en) in drafts)) || (onlyReview && r.before !== undefined)));
      total += rows.length;
      const drawn = rows.slice(0, left); left -= drawn.length;
      return { ...p, rows: drawn };
    }).filter((p) => p.rows.length);
    return { shown, total };
  }, [data, view, words, filtered, onlyChanged, onlyReview, drafts]);

  const texts = useMemo(() => (data?.panels ?? []).flatMap((p) => p.rows.filter((r) => idOf(p.part, r.en) in drafts || idOf(p.part, r.en) in fits).map((r) => ({ part: p.part, en: r.en, text: drafts[idOf(p.part, r.en)] ?? r.text }))), [data, drafts, fits]);
  const bad = texts.filter((t) => wrong(t.en, t.text)).length;
  const write = (id: string, text: string, saved: string) => { setNote(''); setDrafts(({ [id]: _, ...d }) => (text === saved ? d : { ...d, [id]: text })); };
  const confirmIt = (id: string, on: boolean) => { setNote(''); setFits(({ [id]: _, ...f }) => (on ? { ...f, [id]: true } : f)); };
  const clear = () => { setDrafts({}); setFits({}); };
  const save = async () => {
    setBusy(true); setError('');
    try { setData(await api<TranslationsView>('PUT', `/api/admin/locales/${lang}`, { texts })); clear(); setNote(tr('Saved. The app shows the new texts the next time it loads.')); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const choose = (l: AppLocale) => { if (count && !window.confirm(tr('Some translations are not saved yet. Leave and lose them?'))) return; clear(); setNote(''); setError(''); setLang(l); };
  const tag = APP_LOCALES.find((l) => l.code === lang)!, EN = APP_LOCALES[0];

  return (
    <section className="card translations">
      <h2>{tr('Translations')}</h2>
      <p className="muted">{tr("The texts of the app itself, in each language. Keep signs such as {0} and {1} as they are: the app puts names, numbers and links there. Saving makes the language's file anew. When an English text changes, its translations are marked to review.", '{0}', '<0>…</0>')}</p>
      <div className="row tools">
        <label>{tr('Language')}<select value={lang} disabled={busy} onChange={(e) => choose(e.target.value as AppLocale)}>{APP_LOCALES.map((l) => <option key={l.code} value={l.code} lang={l.tag}>{l.flag} {l.name}{data?.toReview[l.code] ? ` · ${tr('{0} to review', data.toReview[l.code])}` : ''}</option>)}</select></label>
        <label>{tr('View')}<select value={view} disabled={!data || !!words || filtered} onChange={(e) => setView(e.target.value)}>{views.map((v) => <option key={v} value={v}>{trd(v)}</option>)}</select></label>
        <label className="grow">{tr('Search all views')}<input type="search" value={find} onChange={(e) => setFind(e.target.value)} /></label>
        <MenuButton className={`icon-btn pick${filtered ? ' on' : ''}`} title={tr('Choose which texts are shown')} items={[
          { label: tr('Show texts that need review'), checked: onlyReview && !english, disabled: english, onClick: () => setOnlyReview(!onlyReview) },
          { label: tr('Only changed texts'), checked: onlyChanged, onClick: () => setOnlyChanged(!onlyChanged) },
        ]}><ChooseIcon /></MenuButton>
      </div>
      {!data ? !error && <Spinner /> : <>
        {!shown.length && <p className="muted">{tr('No text matches.')}</p>}
        {shown.length > 0 && <table className="table">
          <thead><tr><th><span aria-hidden="true">{EN.flag} </span>{english ? tr('English, original') : EN.name}</th><th><span aria-hidden="true">{tag.flag} </span>{tag.name}</th><th aria-label={tr('Actions')} /></tr></thead>
          {shown.map((p) => (
            <tbody key={`${p.view}/${p.panel}/${p.part}`}>
              <tr className="part"><th colSpan={3} scope="rowgroup">{words || filtered ? `${trd(p.view)} › ${trd(p.panel)}` : trd(p.panel)}</th></tr>
              {p.rows.map((r) => {
              const id = idOf(p.part, r.en), text = drafts[id] ?? r.text, edited = id in drafts, no = edited ? wrong(r.en, text) : '', sense = r.en.split('##')[1], en = english ? r.built : r.english, review = r.before !== undefined && !edited && !(id in fits);
              return (
                <tr key={r.en} className={review ? 'review' : edited || id in fits ? 'edited' : text !== r.built ? 'changed' : ''}>
                  <td lang="en">{en}{sense && <span className="muted small"> ({sense})</span>}{r.before !== undefined && <div className="muted small">{tr('Before: {0}', r.before)}</div>}</td>
                  <td><textarea lang={tag.tag} rows={Math.max(1, ...[en, text].map((t) => t.split('\n').reduce((n, line) => n + Math.ceil((line.length || 1) / 46), 0)))} value={text} disabled={busy} aria-label={`${tag.name}: ${en}`} aria-invalid={!!no} onChange={(e) => write(id, e.target.value, r.text)} />
                    {no && <div className="error small" role="alert">{no}</div>}
                    {r.before !== undefined && !edited && <div className="review-line small"><span className="error">{review && tr('To review')}</span><label><input type="checkbox" checked={!review} disabled={busy} onChange={(e) => confirmIt(id, e.target.checked)} />{tr('It still fits')}</label></div>}</td>
                  <td className="actions"><button type="button" className="icon-btn" disabled={busy || text === r.built} title={tr('Back to the original: {0}', r.built)} aria-label={tr('Back to the original: {0}', r.built)} onClick={() => write(id, r.built, r.text)}>↺</button></td>
                </tr>);
            })}</tbody>))}
        </table>}
        {total > MOST && <p className="muted">{tr('The first {0} of {1} texts are shown. Search to see the others.', MOST, total)}</p>}
      </>}
      <div className="save-bar"><Message text={error} onClose={() => setError('')} />
        <div className="row end"><span className="muted small grow" role="status">{note || (count ? (bad ? tr('{0} to correct before saving', bad) : count === 1 ? tr('{0} change not saved', count) : tr('{0} changes not saved', count)) : data?.savedAt ? tr('Last saved: {0}', formatDateTime(data.savedAt)) : '')}</span>
          <button type="button" disabled={busy || !count} onClick={clear}>{tr('Discard changes')}</button>
          <button type="button" className="primary" disabled={busy || !count || bad > 0} onClick={() => void save()}>{tr('Save')}</button></div></div>
    </section>);
}
