import React from 'react';
import MobileClassicPlayer from './fullscreen/MobileClassicPlayer';

// Web keeps one player presentation: the classic player handles desktop and
// narrow viewports internally with the same playback state.
export default function FullScreenPlayer() {
  return <MobileClassicPlayer />;
}
