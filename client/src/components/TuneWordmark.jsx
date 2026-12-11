import React from 'react';

export default function TuneWordmark({ className = '' }) {
  return (
    <span className={`tune-wordmark ${className}`.trim()}>
      <svg
        className="tune-wordmark__icon"
        viewBox="-20 -25 40 50"
        fill="currentColor"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M-1.5,-21.6 Q-1.5,-23.7 0.56,-23.31 L17.45,-20.1 Q19.1,-19.79 19.1,-18.11 V-15.14 Q19.1,-13.58 17.57,-13.87 L7.69,-15.75 Q6.1,-16.05 6.1,-14.43 V10.8 C6.1,12.45 5.9,13.83 5.605,14.87 A12.6,10.2 -14.9 1,1 -2.15,3.45 Q-1.5,3.62 -1.5,3.12 Z" />
      </svg>
      <span className="tune-wordmark__text">Tune</span>
    </span>
  );
}
