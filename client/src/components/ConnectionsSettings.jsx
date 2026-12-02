import React from 'react';
import { useUIStore } from '../store/useUIStore.js';
import { t, useLocale } from '../i18n/index.js';
import SubsonicSettings from './SubsonicSettings.jsx';
import SpeakerSettings from './SpeakerSettings.jsx';
import { useNativeSpeakerHost } from '../instance/speakerHost.js';

export default function ConnectionsSettings() {
  useLocale();
  const authSession = useUIStore((state) => state.authSession);
  const speakerHost = useNativeSpeakerHost();
  const user = authSession.user;

  return (
    <div className="space-y-6 sm:space-y-7 animate-[fade-in_0.2s_ease-out]">
      <header className="border-b border-[var(--line)] pb-4">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink)]">{t('连接与设备')}</h1>
      </header>

      {user?.accountId && <SubsonicSettings key={user.accountId} session={authSession} />}
      {speakerHost && <SpeakerSettings key={`xiaomi-${user?.accountId || 'anon'}`} host={speakerHost} />}
    </div>
  );
}
