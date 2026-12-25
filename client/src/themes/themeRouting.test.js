import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { SHELL_THEME } from '../constants/shellThemes.js';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('theme configuration keeps the fluid theme identifier', () => {
  assert.equal(SHELL_THEME.id, 'fluid');
});

test('fullscreen routing always renders the classic player layout', () => {
  const router = readSource('../components/FullScreenPlayer.jsx');

  assert.match(router, /<MobileClassicPlayer \/>/);
  assert.match(router, /import MobileClassicPlayer from '\.\/fullscreen\/MobileClassicPlayer'/);
  assert.doesNotMatch(router, /PLAYER_MODES|playerMode|DesktopImmersivePlayer|MobileArtistPlayer|useMediaQuery/);
});

test('player mode switcher and per-mode entries are absent from player surfaces', () => {
  const entry = readSource('../components/PlayerMoreMenu.jsx');
  const controls = readSource('../components/PlayerControls.jsx');
  const mobile = readSource('../components/fullscreen/MobilePlayerLayout.jsx');
  const panes = readSource('../components/fullscreen/MobileClassicPanes.jsx');
  assert.equal(existsSync(new URL('../components/PlayerModeChoices.jsx', import.meta.url)), false);
  assert.doesNotMatch(entry, /setPlayerMode|PlayerModeChoices|showPlayerModes|播放器形态/);
  assert.doesNotMatch(controls, /showPlayerModes/);
  assert.doesNotMatch(mobile, /PlayerSkinEntry/);
  assert.match(panes, /<PlayerMoreMenu direction="down" \/>/);
  assert.match(panes, /<PlayerControls \{\.\.\.playerControlsProps\} hideMetadata \/>/);
});

test('classic fullscreen maintains responsive player layout baseline and styles', () => {
  const classicStyles = readSource('../components/fullscreen/classic-player.css');
  const desktopStyles = readSource('../components/fullscreen/classic-desktop.css');
  const mobileStyles = readSource('../components/fullscreen/classic-mobile.css');
  const classicPlayer = [
    readSource('../components/fullscreen/MobileClassicPlayer.jsx'),
    readSource('../components/fullscreen/ClassicDesktopLayout.jsx'),
    readSource('../components/fullscreen/ClassicMobileLayout.jsx'),
    readSource('../components/fullscreen/MobilePlayerLayout.jsx'),
    readSource('../components/fullscreen/MobileClassicPanes.jsx'),
  ].join('\n');
  const controls = readSource('../components/PlayerControls.jsx');
  const lyrics = readSource('../components/LyricsScroller.jsx');
  const playerBar = readSource('../components/PlayerBar.jsx');
  const app = readSource('../app.jsx');

  assert.match(classicPlayer, /lg:flex-row/);
  assert.match(classicPlayer, /<PlayerControls/);
  assert.match(classicPlayer, /<LyricsScroller/);
  assert.doesNotMatch(classicPlayer, /AudioSpectrumCanvas|classic-player__vinyl-container|isPaperTheme/);
  assert.doesNotMatch(classicPlayer, /cover-strip|paper-cover-spectrum/);
  assert.match(classicPlayer, /getPrimaryLyricLine/);
  assert.match(classicPlayer, /paper-mobile-lyric-preview/);
  assert.match(classicPlayer, /layoutRef: controlsRef/);
  assert.match(classicPlayer, /absolute top-6 left-6 z-30 hidden lg:flex/);
  assert.match(classicPlayer, /classic-player__toolbar/);
  assert.doesNotMatch(classicPlayer, /PlayerSkinEntry/);
  assert.match(app, /<PlayerBar motionProfile=\{motionProfile\}/);
  assert.match(playerBar, /const isHidden = activeFullScreen \|\| isSidebarPlayer \|\| isPlacementExit/);
  assert.doesNotMatch(playerBar, /playerMode|isImmersiveMode|const isExpanded|glassMaterial|playerModeSection/);
  assert.match(desktopStyles, /\.classic-player__stage\s*\{[^}]*grid-template-columns:\s*var\(--classic-cover-size\)\s+minmax\(0,\s*1fr\);[^}]*gap:\s*var\(--classic-gap\);/);
  assert.match(desktopStyles, /--classic-controls-width:\s*var\(--classic-cover-size\);/);
  const transportStrokeWidth = Number(controls.match(/\bconst iconStrokeWidth\s*=\s*(\d+(?:\.\d+)?)\s*;/)?.[1]);
  assert.ok(transportStrokeWidth > 2.2, 'classic transport icons use a heavier stroke than the previous 2.2 width');
  assert.match(controls, /<PlaybackModeIcon\b[^>]*strokeWidth=\{iconStrokeWidth\}/);
  assert.match(controls, /<ListMusic\b[^>]*strokeWidth=\{iconStrokeWidth\}/);
  assert.match(controls, /fill="currentColor"/);
  assert.match(lyrics, /iconStrokeWidth = 1\.75/);
  assert.match(classicStyles, /\.classic-controls__progress-fill \{[\s\S]*#ffffff/);
  assert.match(classicStyles, /\.paper-classic-player \.classic-controls__menu-icon \{[\s\S]*color: color-mix\(in srgb, var\(--ink\) 78%, transparent\);[\s\S]*opacity: 1/);
  assert.match(classicStyles, /\.classic-controls__menu-item\[data-active='true'\] \.classic-controls__menu-icon \{[\s\S]*color: var\(--accent\)/);
  assert.match(classicStyles, /\.classic-controls__icon\[data-active='true'\]/);
  assert.doesNotMatch(classicStyles, /paper-cover-spectrum/);
  assert.match(mobileStyles, /\.paper-mobile-lyric-preview__row \{[\s\S]*font-size: 18px/);
  assert.match(mobileStyles, /\.paper-mobile-lyric-preview__row \{[\s\S]*line-height: 28px/);
  assert.match(mobileStyles, /\.paper-mobile-lyric-preview__viewport \{[\s\S]*mask-image: linear-gradient/);
  assert.match(mobileStyles, /@media \(min-width: 1024px\)[\s\S]*\.paper-mobile-lyric-preview[\s\S]*display: none/);
  assert.match(classicStyles, /\.paper-classic-player \.classic-controls__play \{/);
  assert.doesNotMatch(classicStyles, /paper-classic__backdrop/);
});
