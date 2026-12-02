import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const flatten = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(flatten)] : [];

test('editing lyric policy survives a same-account session refresh and saves with the current CSRF token', async () => {
  const calls = [];
  const policy = { revision: 4, value: { onlineEnabled: true, completionEnabled: true, targetLanguage: 'zh' } };
  const harness = createBackgroundModuleHarness({ file: new URL('./LyricWorkbenchSettings.jsx', import.meta.url), globals: { AbortController, AbortSignal },
    modules: {
      '../../../shared/lyricSources.js': { LYRIC_TRANSLATION_TARGETS: ['zh'], MAX_LYRIC_SOURCES: 8 },
      '../../../shared/extensions/web/lyrics-workbench/shared/translation-languages.js': { translationTargetLabel: value => value },
      '../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../instance/api.js': { async instanceRequest(path, options) {
        calls.push({ path, options });
        if (path === 'admin/ai/plans') return { plans: [{ id: 'aim_one', model: 'fixture', name: 'Plan', isDefault: true, enabled: true, hasKey: true }] };
        if (options.method === 'PUT') return { revision: 5, value: options.body.value };
        return policy;
      } },
      './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
      './SettingsReadOnly.jsx': { SettingsInput: 'input', SettingsTextarea: 'textarea' },
    },
  });
  harness.render({ session: { user: { accountId: 'same-admin' }, csrfToken: 'old' } });
  await flushBackgroundAsync();
  flatten(harness.render()).find(node => node.type === 'section').props.action.props.onClick();
  const view = harness.render({ session: { user: { accountId: 'same-admin' }, csrfToken: 'current' } });
  assert.ok(flatten(view).some(node => node.type === 'dialog'));
  const select = flatten(view).find(node => node.type === 'select');
  assert.equal(select.props.value, 'aim_one');
  select.props.onChange({ target: { value: '' } });
  flatten(harness.render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  const mutation = calls.find(call => call.options.method === 'PUT');
  assert.equal(mutation.options.csrfToken, 'current');
  assert.equal(mutation.options.body.value.aiProfileId, null);
  assert.equal(mutation.options.body.expectedRevision, 4);
  assert.equal(calls.length, 3);
  harness.unmount();
});
