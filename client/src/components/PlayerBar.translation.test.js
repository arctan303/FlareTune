import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const playerBar = readFileSync(new URL('./PlayerBar.jsx', import.meta.url), 'utf8');
const playerBarCss = readFileSync(new URL('../styles/player-bar.css', import.meta.url), 'utf8');

test('compact PlayerBar lyric preview consumes the source-agnostic translation state', () => {
  assert.match(playerBar, /translationEnabled: state\.translationEnabled/);
  assert.match(playerBar, /translationSupported: state\.translationSupported/);
  assert.match(playerBar, /canTranslate=\{translationSupported\}/);
  assert.doesNotMatch(playerBar, /lyricsAiAvailable|canManageLyrics|usePluginAvailable/);
  assert.doesNotMatch(playerBar, /setTranslationEnabled|requestLyricsTranslationCompletion/);
  assert.doesNotMatch(playerBar, /playerMode|isImmersiveMode|const isExpanded|glassMaterial|isImmersiveBottom|useThemeStore/);
});

test('translation action ring styles in the player bar stylesheet remain on the outer ring', () => {
  assert.match(playerBarCss, /lyrics-translation-action::after[\s\S]*inset: -4px/);
  assert.match(playerBarCss, /lyrics-translation-action\[data-translation-state='pending'\]\[aria-busy='true'\]::after[\s\S]*animation: lyrics-translation-breathe/);
  assert.doesNotMatch(playerBarCss, /lyrics-translation-action\[data-translation-state='pending'\](?:\[aria-busy='true'\])?\s*\{[^}]*animation:/);
  assert.doesNotMatch(readFileSync(new URL("../styles/player-bar.css", import.meta.url), 'utf8'), /prefers-reduced-motion/);
});
