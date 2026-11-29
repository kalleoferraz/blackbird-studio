import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './api.ts';
import type { Me } from './types.ts';
import { Login, ChangePassword } from './Login.tsx';
import { Admin } from './Admin.tsx';
import { Projects } from './Projects.tsx';
import { ProjectView } from './ProjectView.tsx';
import { ScriptView } from './ScriptView.tsx';

export interface Route { name: 'home' | 'project' | 'script' | 'admin'; projectId?: string; segmentId?: string; docId?: string }

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'admin') return { name: 'admin' };
  if (parts[0] === 'p' && parts[1]) {
    if (parts[2] === 's') return { name: 'script', projectId: parts[1], segmentId: parts[3] };
    if (parts[2] === 'd' && parts[3]) return { name: 'script', projectId: parts[1], docId: parts[3].split('?')[0] };
    return { name: 'project', projectId: parts[1] };
  }
  return { name: 'home' };
}
export const go = (path: string) => { location.hash = path; };

/** The document holding unsaved text, set by its view: leaving it asks first. */
export const unsaved = { docId: null as string | null };
export const mayLeave = () => !unsaved.docId || window.confirm('This document has unsaved changes. Leave and lose them?');

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route, setRoute] = useState<Route>(() => parse(location.hash));
  const [account, setAccount] = useState(false);

  const load = useCallback(async () => {
    try { setMe(await api<Me>('GET', '/api/me')); } catch { setMe(null); }
  }, []);
  useEffect(() => { setUnauthorizedHandler(() => setMe(null)); void load(); }, [load]);
  const shownHash = useRef(location.hash);
  useEffect(() => {
    const h = () => {
      const next = parse(location.hash);
      if (unsaved.docId && next.docId !== unsaved.docId) {
        if (!mayLeave()) { history.replaceState(history.state, '', shownHash.current || '#/'); return; }
        unsaved.docId = null;
      }
      shownHash.current = location.hash;
      setRoute(next);
    };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);

  if (me === undefined) return <div className="center muted">Loading…</div>;
  if (me === null) return <Login onLogin={setMe} />;
  if (me.user.mustChangePassword) return <ChangePassword forced onDone={setMe} />;
  const logout = async () => { if (!mayLeave()) return; unsaved.docId = null; await api('POST', '/api/logout', {}); setMe(null); setAccount(false); go('/'); };
  if (account) return <ChangePassword onDone={(m) => { setMe(m); setAccount(false); }} onCancel={() => setAccount(false)} />;

  if (me.user.isAdmin) return <Admin me={me} onLogout={logout} />;
  if (route.name === 'script' && route.projectId) return <ScriptView me={me} projectId={route.projectId} segmentId={route.segmentId} docId={route.docId} onAccount={() => { if (mayLeave()) { unsaved.docId = null; setAccount(true); } }} onLogout={logout} />;
  if (route.name === 'project' && route.projectId) return <ProjectView me={me} projectId={route.projectId} onLogout={logout} onAccount={() => setAccount(true)} />;
  return <Projects me={me} onLogout={logout} onAccount={() => setAccount(true)} />;
}
