export const TRUE_PEAK_HEADROOM = 0.98;
export const MAX_NORMALIZATION_GAIN = 4;
const GAIN_EPSILON = 0.001;
const RAMP_TIME_CONSTANT_SEC = 0.015;

export function computeNormalizationGain(song, { enabled = true } = {}) {
  if (!enabled || !song) return 1;
  const gainDb = song.trackGainDb;
  const peak = song.trackPeak;
  if (typeof gainDb !== 'number' || !Number.isFinite(gainDb) || gainDb < -60 || gainDb > 30) return 1;
  if (typeof peak !== 'number' || !Number.isFinite(peak) || peak <= 0) return 1;
  const linearGain = 10 ** (gainDb / 20);
  const peakLimited = TRUE_PEAK_HEADROOM / peak;
  const clamped = Math.min(linearGain, peakLimited, MAX_NORMALIZATION_GAIN);
  return Number.isFinite(clamped) && clamped > 0 ? clamped : 1;
}

export function isSameOriginAudioUrl(rawUrl, origin = typeof window !== 'undefined' ? window.location?.origin : '') {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (!origin) return false;
  try {
    return new URL(trimmed, origin).origin === origin;
  } catch {
    return false;
  }
}

function applyGainValue(gainParam, context, value) {
  if (!gainParam) return;
  const now = Number.isFinite(context?.currentTime) ? context.currentTime : 0;
  if (typeof gainParam.setTargetAtTime === 'function') {
    try {
      gainParam.setTargetAtTime(value, now, RAMP_TIME_CONSTANT_SEC);
      return;
    } catch {
      // Fall back to direct assignment for partial mocks or restricted contexts.
    }
  }
  gainParam.value = value;
}

export function createLoudnessController({
  AudioContextClass = null,
  getOrigin = () => (typeof window !== 'undefined' ? window.location?.origin || '' : ''),
} = {}) {
  let audioElement = null;
  let context = null;
  let sourceNode = null;
  let gainNode = null;
  let degraded = false;
  let lastGain = 1;

  const resolveAudioContext = () => {
    if (AudioContextClass) return AudioContextClass;
    if (typeof window === 'undefined') return null;
    return window.AudioContext || window.webkitAudioContext || null;
  };

  const ensureAttached = (audio) => {
    if (degraded || !audio) return false;
    if (audioElement === audio && context && context.state !== 'closed' && gainNode) {
      return true;
    }
    const Ctor = resolveAudioContext();
    if (!Ctor) {
      degraded = true;
      return false;
    }
    try {
      if (context && context.state !== 'closed') {
        context.close?.().catch?.(() => {});
      }
      context = new Ctor();
      if (context.state === 'closed') {
        degraded = true;
        return false;
      }
      sourceNode = context.createMediaElementSource(audio);
      gainNode = context.createGain();
      gainNode.gain.value = 1;
      sourceNode.connect(gainNode);
      gainNode.connect(context.destination);
      audioElement = audio;
      return true;
    } catch {
      degraded = true;
      try { sourceNode?.disconnect?.(); } catch {}
      try { gainNode?.disconnect?.(); } catch {}
      try { if (context?.state !== 'closed') context?.close?.().catch?.(() => {}); } catch {}
      context = null;
      sourceNode = null;
      gainNode = null;
      audioElement = null;
      return false;
    }
  };

  const resumeIfNeeded = () => {
    if (context && context.state === 'suspended' && typeof context.resume === 'function') {
      context.resume().catch(() => {});
    }
  };

  const sync = ({ audio, song, enabled = true, speakerOutputEnabled = false } = {}) => {
    const bypass = Boolean(speakerOutputEnabled) || !enabled;
    const rawUrl = song?.audio_url || audio?.currentSrc || audio?.getAttribute?.('src') || audio?.src || '';
    const sameOrigin = isSameOriginAudioUrl(rawUrl, getOrigin());
    const targetGain = bypass || !sameOrigin ? 1 : computeNormalizationGain(song, { enabled });
    const needsCompensation = Math.abs(targetGain - 1) > GAIN_EPSILON;

    if (!audio || degraded) {
      lastGain = 1;
      return { attached: false, gain: 1, bypassed: true, degraded };
    }

    if (!context) {
      if (!needsCompensation) {
        lastGain = 1;
        return { attached: false, gain: 1, bypassed: bypass || !sameOrigin, degraded: false };
      }
      if (!ensureAttached(audio)) {
        lastGain = 1;
        return { attached: false, gain: 1, bypassed: true, degraded: true };
      }
    }

    if (audioElement !== audio) {
      lastGain = 1;
      return { attached: false, gain: 1, bypassed: true, degraded };
    }

    applyGainValue(gainNode.gain, context, targetGain);
    lastGain = targetGain;
    if (!bypass && !audio.paused) {
      resumeIfNeeded();
    }
    return {
      attached: true,
      gain: targetGain,
      bypassed: bypass || !sameOrigin || !needsCompensation,
      degraded: false,
    };
  };

  const dispose = () => {
    try { sourceNode?.disconnect?.(); } catch {}
    try { gainNode?.disconnect?.(); } catch {}
    if (context && context.state !== 'closed') {
      context.close?.().catch?.(() => {});
    }
    context = null;
    sourceNode = null;
    gainNode = null;
    audioElement = null;
    lastGain = 1;
  };

  return {
    sync,
    resumeIfNeeded,
    dispose,
    getState: () => ({ attached: Boolean(context && gainNode), gain: lastGain, degraded }),
  };
}
