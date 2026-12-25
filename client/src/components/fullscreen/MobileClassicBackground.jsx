import React from 'react';
import AppleFluidCanvas from './AppleFluidCanvas.jsx';

export default function MobileClassicBackground({
  isPlaying,
  isBuffering,
  suspendPlayerEffects,
  coverUrl,
  hasEntered,
  palette,
}) {
  return coverUrl && hasEntered ? (
    <AppleFluidCanvas
      coverUrl={coverUrl}
      palette={palette}
      isPlaying={isPlaying}
      isBuffering={isBuffering}
      suspended={suspendPlayerEffects}
    />
  ) : null;
}
