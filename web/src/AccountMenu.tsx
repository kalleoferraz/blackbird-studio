import { tr } from './i18n.ts';
import { useState } from 'react';
import { IntegrationsDialog } from './Integrations.tsx';
import { envInfo } from './env.ts';
import { PersonFace } from './PersonFace.tsx';
import type { Me } from './types.ts';
import { CopyIcon, copyText } from './copy.tsx';
import { MenuButton, type MenuItem } from './ui.tsx';

/** The account items every menu ends with. The script's menu has its own Integrations, with the project's part. */
export const accountItems = (onAccount: () => void, onLogout: () => void, onIntegrations?: () => void): MenuItem[] => [
  { label: tr('Account settings'), onClick: onAccount },
  ...(onIntegrations ? [{ label: tr('Integrations'), onClick: onIntegrations }] : []),
  { label: tr('Sign out'), onClick: onLogout },
  ...envItem(),
];

/** Outside the live app, and in it for developers: where this is and which commit it runs, by its short form as git writes it. A click copies the whole hash. */
function envItem(): MenuItem[] {
  const { env, commit } = envInfo();
  if (env === 'live' && commit === undefined) return [];
  return ['sep', { label: { local: tr('Local'), preview: tr('Preview'), live: tr('Live') }[env], hint: commit ? <span className="copy-hint" title={tr('Copy the commit')}><code>{commit.slice(0, 7)}</code><span role="img" aria-label={tr('Copy the commit')}><CopyIcon /></span></span> : tr('commit unknown'), disabled: !commit, onClick: () => { if (commit) void copyText(commit); } }];
}

/** The signed-in person's name, with a menu: account settings, integrations and sign out. */
export function AccountMenu({ me, onAccount, onLogout }: { me: Me; onAccount: () => void; onLogout: () => void }) {
  const [integrations, setIntegrations] = useState(false);
  return <>
    <MenuButton className="acct-btn" title={tr('Account')} items={accountItems(onAccount, onLogout, () => setIntegrations(true))}><PersonFace name={me.user.displayName} pictureId={me.user.pictureId} /> {me.user.displayName} ▾</MenuButton>
    {integrations && <IntegrationsDialog onClose={() => setIntegrations(false)} />}
  </>;
}
