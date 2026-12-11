import { create } from 'zustand';
import { isListeningPreference, listeningPreferenceDefaults, normalizeListeningPreferences } from '../../../shared/listeningPreferences.js';
import { instanceRequest } from '../instance/api.js';
import { useUIStore } from './useUIStore.js';

const resource = 'account/listening-preferences';
const storageKey = accountId => `flaretune:listening-preferences:v1:${accountId}`;

export const useListeningPreferences = create((set, get) => {
  let generation = 0;
  let sessionKey = null;

  function isCurrent(session, attempt) {
    const active = useUIStore.getState().authSession;
    return generation === attempt && active?.authenticated && active.csrfToken === session.csrfToken
      && active.user?.accountId === session.user.accountId;
  }

  return {
    preferences: listeningPreferenceDefaults,
    loading: false,
    saving: false,
    status: null,

    async load(session) {
      const accountId = session?.authenticated ? session.user?.accountId : null;
      const key = accountId && `${accountId}:${session.csrfToken}`;
      if (sessionKey === key) return;
      sessionKey = key;
      const attempt = ++generation;
      let preferences = listeningPreferenceDefaults;
      if (accountId) {
        try { preferences = normalizeListeningPreferences(JSON.parse(localStorage.getItem(storageKey(accountId)))); }
        catch { /* Use the defaults when browser storage is unavailable. */ }
      }
      set({ preferences, loading: Boolean(accountId), saving: false, status: null });
      if (!accountId) return;
      try {
        const data = await instanceRequest(resource, { expectedAccountId: accountId, signal: AbortSignal.timeout(8000) });
        if (!isCurrent(session, attempt)) return;
        preferences = normalizeListeningPreferences(data.preferences);
        set({ preferences });
        try { localStorage.setItem(storageKey(accountId), JSON.stringify(preferences)); } catch { /* Optional cache. */ }
      } catch (error) {
        if (isCurrent(session, attempt)) set({ status: error.status === 404 || error.status === 0 ? 'local' : 'error' });
      } finally {
        if (isCurrent(session, attempt)) set({ loading: false });
      }
    },

    async change(field, value) {
      const session = useUIStore.getState().authSession;
      const accountId = session?.user?.accountId;
      const attempt = generation;
      if (!session?.authenticated || !accountId || sessionKey !== `${accountId}:${session.csrfToken}`
          || get().loading || get().saving || !isListeningPreference(field, value)) return;
      set({ saving: true, status: null });
      let status = null;
      try {
        await instanceRequest(resource, {
          method: 'PATCH', body: { [field]: value }, csrfToken: session.csrfToken,
          expectedAccountId: accountId, signal: AbortSignal.timeout(8000),
        });
      } catch (error) {
        status = error.status === 404 || error.status === 0 ? 'local' : 'error';
      }
      if (!isCurrent(session, attempt)) return;
      if (status === 'error') {
        set({ saving: false, status });
        return;
      }
      const preferences = { ...get().preferences, [field]: value };
      set({ preferences, saving: false, status });
      try { localStorage.setItem(storageKey(accountId), JSON.stringify(preferences)); } catch { /* Optional cache. */ }
    },
  };
});
