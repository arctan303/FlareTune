import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('SettingsView natively embeds appearance mode without retired player mode choices or public pages', () => {
  const settings = readSource('./SettingsView.jsx');

  // 1. 外观模式
  assert.match(settings, /外观模式/);
  assert.match(settings, /浅色模式/);
  assert.match(settings, /深色模式/);
  assert.match(settings, /跟随系统/);
  assert.match(settings, /selectTheme\?\.\(event\.target\.value\)/);
  assert.match(settings, /value=\{themePreference\}/);

  // 2. 播放器形态切换已移除：经典播放器是唯一形态
  assert.doesNotMatch(settings, /PLAYER_MODE_META|AVAILABLE_PLAYER_MODES|playerModes|PlayerModeMockup|playerModeSection|setPlayerMode|播放器外观/);
  assert.doesNotMatch(settings, /setImmersiveBgMode|沉浸背景：/);

  assert.doesNotMatch(settings, /全站壁纸|Wallpaper|CARD_GLASS/);

  assert.doesNotMatch(settings, /关于与版权|SITE_PROFILE|dmca@arcinks\.com|VERSION/);

  // 3. 抽屉解耦：不使用抽屉包装
  assert.doesNotMatch(settings, /DrawerFrame/);
  assert.doesNotMatch(settings, /useDrawerTransition/);
  assert.doesNotMatch(settings, /setIsSkinPickerOpen\(true\)/);
});
