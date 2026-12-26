import { useState } from 'react';
import { IntegrationsDialog } from './Integrations.tsx';
import { envInfo } from './env.ts';
import type { Me } from './types.ts';
import { CopyIcon, copyText } from './copy.tsx';
import { MenuButton, type MenuItem } from './ui.tsx';

/** The account items every menu ends with. The script's menu has its own Integrations, with the project's part. */
export const accountItems = (onAccount: () => void, onLogout: () => void, onIntegrations?: () => void): MenuItem[] => [
  { label: 'Account settings', onClick: onAccount },
  ...(onIntegrations ? [{ label: 'Integrations', onClick: onIntegrations }] : []),
  { label: 'Sign out', onClick: onLogout },
  ...envItem(),
];

/** Outside the live app, and in it for developers: where this is and which commit it runs, by its short form as git writes it. A click copies the whole hash. */
function envItem(): MenuItem[] {
  const { env, commit } = envInfo();
  if (env === 'live' && commit === undefined) return [];
  return ['sep', { label: `${{ local: 'Local', preview: 'Preview', live: 'Live' }[env]} ${commit ? commit.slice(0, 7) : ''}`.trim(), hint: commit ? <span className="copy-hint" role="img" aria-label="Copy the commit" title="Copy the commit"><CopyIcon /></span> : 'commit unknown', disabled: !commit, onClick: () => { if (commit) void copyText(commit); } }];
}

/** The signed-in person's name, with a menu: account settings (password), integrations and sign out. */
export function AccountMenu({ me, onAccount, onLogout }: { me: Me; onAccount: () => void; onLogout: () => void }) {
  const [integrations, setIntegrations] = useState(false);
  return <>
    <MenuButton className="acct-btn" title="Account" items={accountItems(onAccount, onLogout, () => setIntegrations(true))}>{me.user.displayName} ▾</MenuButton>
    {integrations && <IntegrationsDialog onClose={() => setIntegrations(false)} />}
  </>;
}
