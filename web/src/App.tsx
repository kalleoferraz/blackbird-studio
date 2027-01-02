import { switchLocale, tr } from './i18n.ts';
import { keepFor } from './aiKeep.ts';
import { loadEnv } from './env.ts';
import { refreshVoiceStatus } from './voiceStatus.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './api.ts';
import { chosenEdition } from './edition.ts';
import type { Me } from './types.ts';
import { claimFor, wipeOffline } from './offline/cache.ts';
import { waitingCount } from './offline/outbox.ts';
import { OfflinePanel } from './offline/OfflineUi.tsx';
import { Login, ForcedPassword } from './Login.tsx';
import { AccountSettings } from './AccountSettings.tsx';
import { Spinner } from './Spinner.tsx';
import { ShortcutSheet } from './ShortcutSheet.tsx';
import { UpdateWatch } from './UpdateWatch.tsx';
import { Admin } from './Admin.tsx';
import { Projects } from './Projects.tsx';
import { ProjectView } from './ProjectView.tsx';
import { ScriptView } from './ScriptView.tsx';
import { IntegrationsDialog } from './Integrations.tsx';
import type { KeyCheck } from '../../src/shared/key-file.ts';

export interface Route { name: 'home' | 'project' | 'script' | 'admin'; tab?: string; projectId?: string; segmentId?: string; docId?: string }

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'admin') return { name: 'admin', tab: parts[1] };
  if (parts[0] === 'p' && parts[1]) {
    if (parts[2] === 's') return { name: 'script', projectId: parts[1], segmentId: parts[3] };
    if (parts[2] === 'd' && parts[3]) return { name: 'script', projectId: parts[1], docId: parts[3].split('?')[0] };
    return { name: 'project', projectId: parts[1] };
  }
  return { name: 'home' };
}
export const go = (path: string) => { location.hash = path; };

/** The open documents holding unsaved text, set by their views: leaving the media project's Script View asks first. */
export const unsaved = { projectId: '', docs: new Set<string>() };
export const mayLeave = () => !unsaved.docs.size || window.confirm(unsaved.docs.has('translations') ? tr('Some translations are not saved yet. Leave and lose them?') : (unsaved.docs.size === 1 ? tr('A document has unsaved changes. Leave and lose them?') : tr('{0} documents have unsaved changes. Leave and lose them?', unsaved.docs.size)));

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  return <><Pages me={me} setMe={setMe} /><UpdateWatch who={me?.user.id} busy={() => unsaved.docs.size > 0} />{me && <ShortcutSheet />}</>;
}

function Pages({ me, setMe }: { me: Me | null | undefined; setMe: (me: Me | null) => void }) {
  const [route, setRoute] = useState<Route>(() => parse(location.hash));
  const [account, setAccount] = useState(false);
  // Switching the edition shows the script anew, in that edition (the views are kept per edition), at the address it has set.
  const [, setEditionTick] = useState(0);
  useEffect(() => { const h = () => { setEditionTick((n) => n + 1); setRoute(parse(location.hash)); }; window.addEventListener('edition-changed', h); return () => window.removeEventListener('edition-changed', h); }, []);

  const load = useCallback(async () => {
    try { const m = await api<Me>('GET', '/api/me'); await claimFor(m.user.id); if (m.user.locale && switchLocale(m.user.locale)) return; setMe(m); } catch { setMe(null); }
  }, [setMe]);
  useEffect(() => { setUnauthorizedHandler(() => setMe(null)); void load(); }, [load, setMe]);
  const userId = me?.user.id;
  useEffect(() => { void loadEnv(); }, [userId]);
  // Once per load or sign-in: do the keys this person saved work? If not, or with none saved, Integrations opens by itself.
  const [keys, setKeys] = useState<KeyCheck | null>(null);
  const uses = !!me && !me.user.isAdmin && !me.user.mustChangePassword;
  useEffect(() => {
    setKeys(null);
    if (!uses) return;
    let on = true;
    void api<KeyCheck>('GET', '/api/me/integrations/check').then((c) => { if (on && c.open) setKeys(c); }).catch(() => { /* offline: asked at the next load */ });
    return () => { on = false; };
  }, [userId, uses]);
  const shownHash = useRef(location.hash);
  useEffect(() => {
    const h = () => {
      const next = parse(location.hash);
      if (unsaved.docs.size && !(next.name === 'script' && next.projectId === unsaved.projectId)) {
        if (!mayLeave()) { history.replaceState(history.state, '', shownHash.current || '#/'); return; }
        unsaved.docs.clear();
      }
      shownHash.current = location.hash;
      setRoute(next);
    };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);

  if (me === undefined) return <Spinner size="page" />;
  if (me === null) return <Login onLogin={(m) => { if (m.user.locale && switchLocale(m.user.locale)) return; void claimFor(m.user.id).then(() => setMe(m)); }} />;
  if (me.user.mustChangePassword) return <ForcedPassword onDone={setMe} />;
  const logout = async () => { if (!mayLeave()) return;
    const waiting = waitingCount();
    if (waiting && !window.confirm((waiting === 1 ? tr('An edit made offline has not reached the server yet. Logging out deletes it. Log out anyway?') : tr('{0} edits made offline have not reached the server yet. Logging out deletes them. Log out anyway?', waiting)))) return; unsaved.docs.clear(); await api('POST', '/api/logout', {}); await wipeOffline(); keepFor(''); refreshVoiceStatus(); setMe(null); setAccount(false); go('/'); };
  const settings = account && <AccountSettings me={me} onMe={setMe} onClose={() => setAccount(false)} />;

  if (me.user.isAdmin) return <><Admin me={me} tab={route.tab === 'translations' ? 'translations' : ''} onLogout={logout} onAccount={() => setAccount(true)} />{settings}</>;
  const signedIn: Me = me;
  return <>{page()}{settings}<OfflinePanel />{keys && <IntegrationsDialog check={keys} onClose={() => { setKeys(null); window.dispatchEvent(new Event('ai-changed')); }} />}</>;
  function page() {
  if (route.name === 'script' && route.projectId) return <ScriptView key={`${route.projectId}:${chosenEdition(route.projectId) ?? ''}`} me={signedIn} projectId={route.projectId} segmentId={route.segmentId} docId={route.docId} onAccount={() => setAccount(true)} onLogout={logout} />;
  if (route.name === 'project' && route.projectId) return <ProjectView me={signedIn} projectId={route.projectId} onLogout={logout} onAccount={() => setAccount(true)} />;
  return <Projects me={signedIn} onLogout={logout} onAccount={() => setAccount(true)} />;
  }
}
