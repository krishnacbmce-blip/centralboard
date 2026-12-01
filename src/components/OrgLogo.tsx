import { useState } from 'react';
import { OrganizationConfig } from '../types/dualOrg';

interface OrgLogoProps {
  org: OrganizationConfig;
  size?: 'sm' | 'md' | 'lg';
}

export function OrgLogo({ org, size = 'md' }: OrgLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const dims =
    size === 'sm' ? 'h-9 w-9 text-xs' : size === 'lg' ? 'h-16 w-16 text-base' : 'h-12 w-12 text-sm';

  if (imgFailed || !org.logoUrl) {
    return (
      <div
        className={`${dims} rounded-lg flex items-center justify-center font-bold text-white shrink-0 border border-white/20`}
        style={{ backgroundColor: org.config.primaryColor }}
        title={org.fullName}
      >
        {org.shortName}
      </div>
    );
  }

  return (
    <div
      className={`${dims} rounded-lg bg-white border border-slate-200 p-1 flex items-center justify-center shrink-0 overflow-hidden`}
    >
      <img
        src={org.logoUrl}
        alt={`${org.shortName} Official Logo`}
        referrerPolicy="no-referrer"
        className="w-full h-full object-contain"
        onError={() => setImgFailed(true)}
      />
    </div>
  );
}
