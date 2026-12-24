import { useState } from 'react';
import { IntegrationsDialog } from './Integrations.tsx';
import type { Me } from './types.ts';
import { MenuButton, type MenuItem } from './ui.tsx';

/** The account items every menu ends with. The script's menu has its own Integrations, with the project's part. */
export const accountItems = (onAccount: () => void, onLogout: () => void, onIntegrations?: () => void): MenuItem[] => [
  { label: 'Account settings', onClick: onAccount },
  ...(onIntegrations ? [{ label: 'Integrations', onClick: onIntegrations }] : []),
  { label: 'Sign out', onClick: onLogout },
];

/** The signed-in person's name, with a menu: account settings (password), integrations and sign out. */
export function AccountMenu({ me, onAccount, onLogout }: { me: Me; onAccount: () => void; onLogout: () => void }) {
  const [integrations, setIntegrations] = useState(false);
  return <>
    <MenuButton className="acct-btn" title="Account" items={accountItems(onAccount, onLogout, () => setIntegrations(true))}>{me.user.displayName} ▾</MenuButton>
    {integrations && <IntegrationsDialog onClose={() => setIntegrations(false)} />}
  </>;
}
