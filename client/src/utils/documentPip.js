export function isDocumentPipSupported(win = globalThis.window) {
    return Boolean(
        win
        && win.documentPictureInPicture
        && typeof win.documentPictureInPicture.requestWindow === 'function',
    );
}

export function getActiveLyricLineText({ lyrics, currentLyricIndex, translationEnabled = false } = {}) {
    if (!Array.isArray(lyrics) || lyrics.length === 0) return { primary: '', secondary: '' };
    const idx = Number.isInteger(currentLyricIndex) ? currentLyricIndex : -1;
    const line = idx >= 0 && idx < lyrics.length ? lyrics[idx] : null;
    if (!line) return { primary: '', secondary: '' };
    const primary = typeof line.text === 'string' ? line.text.trim() : '';
    const secondary = translationEnabled && typeof line.translation === 'string'
        ? line.translation.trim()
        : '';
    return { primary, secondary };
}

const PIP_STYLES = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #121318;
    color: #f4f5f8;
    user-select: none;
}
.ft-pip {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    height: 100%;
    padding: 12px 14px;
    background: linear-gradient(145deg, #1b1d26 0%, #101116 100%);
}
.ft-pip__top {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
}
.ft-pip__cover {
    width: 52px;
    height: 52px;
    border-radius: 10px;
    object-fit: cover;
    background: rgba(255,255,255,0.08);
    flex-shrink: 0;
}
.ft-pip__meta {
    min-width: 0;
    flex: 1;
}
.ft-pip__title {
    font-size: 14px;
    font-weight: 700;
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ft-pip__artist {
    margin-top: 2px;
    font-size: 12px;
    color: rgba(244,245,248,0.68);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ft-pip__lyric-box {
    min-height: 36px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
}
.ft-pip__lyric {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.35;
    color: #ffffff;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ft-pip__translation {
    font-size: 11px;
    line-height: 1.3;
    color: rgba(244,245,248,0.65);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ft-pip__controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 16px;
}
.ft-pip__btn {
    border: 0;
    border-radius: 999px;
    background: rgba(255,255,255,0.1);
    color: #f4f5f8;
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    cursor: pointer;
    transition: background 150ms ease, transform 120ms ease;
}
.ft-pip__btn:hover { background: rgba(255,255,255,0.18); }
.ft-pip__btn:active { transform: scale(0.92); }
.ft-pip__btn--play {
    width: 38px;
    height: 38px;
    background: #ffffff;
    color: #121318;
    font-size: 15px;
}
.ft-pip__btn--play:hover { background: #e8eaef; }
`;

export function createDocumentPipController({
    windowImpl = globalThis.window,
    onPrev,
    onTogglePlay,
    onNext,
    onOpenChange,
} = {}) {
    let pipWindow = null;
    let elements = null;

    const cleanup = () => {
        pipWindow = null;
        elements = null;
        onOpenChange?.(false);
    };

    const mountMarkup = (win) => {
        const doc = win.document;
        const style = doc.createElement('style');
        style.textContent = PIP_STYLES;
        doc.head?.appendChild(style);

        const root = doc.createElement('div');
        root.className = 'ft-pip';

        const top = doc.createElement('div');
        top.className = 'ft-pip__top';

        const cover = doc.createElement('img');
        cover.className = 'ft-pip__cover';
        cover.alt = '';

        const meta = doc.createElement('div');
        meta.className = 'ft-pip__meta';

        const title = doc.createElement('div');
        title.className = 'ft-pip__title';

        const artist = doc.createElement('div');
        artist.className = 'ft-pip__artist';

        meta.appendChild(title);
        meta.appendChild(artist);
        top.appendChild(cover);
        top.appendChild(meta);

        const lyricBox = doc.createElement('div');
        lyricBox.className = 'ft-pip__lyric-box';

        const lyric = doc.createElement('div');
        lyric.className = 'ft-pip__lyric';

        const translation = doc.createElement('div');
        translation.className = 'ft-pip__translation';

        lyricBox.appendChild(lyric);
        lyricBox.appendChild(translation);

        const controls = doc.createElement('div');
        controls.className = 'ft-pip__controls';

        const prevBtn = doc.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'ft-pip__btn';
        prevBtn.textContent = '⏮';
        prevBtn.addEventListener('click', () => onPrev?.());

        const playBtn = doc.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'ft-pip__btn ft-pip__btn--play';
        playBtn.addEventListener('click', () => onTogglePlay?.());

        const nextBtn = doc.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'ft-pip__btn';
        nextBtn.textContent = '⏭';
        nextBtn.addEventListener('click', () => onNext?.());

        controls.appendChild(prevBtn);
        controls.appendChild(playBtn);
        controls.appendChild(nextBtn);

        root.appendChild(top);
        root.appendChild(lyricBox);
        root.appendChild(controls);

        doc.body.textContent = '';
        doc.body.appendChild(root);

        elements = { cover, title, artist, lyric, translation, prevBtn, playBtn, nextBtn };
    };

    const update = ({
        title = '',
        artist = '',
        coverUrl = '/placeholder-album.svg',
        lyricPrimary = '',
        lyricSecondary = '',
        isPlaying = false,
        labels = {},
    } = {}) => {
        if (!pipWindow || !elements) return false;
        if (pipWindow.document) {
            pipWindow.document.title = title ? `${title} · FlareTune` : 'FlareTune';
        }
        elements.title.textContent = title;
        elements.artist.textContent = artist;
        if (elements.cover.getAttribute('src') !== coverUrl) {
            elements.cover.setAttribute('src', coverUrl);
        }
        elements.lyric.textContent = lyricPrimary || labels.noLyrics || '';
        elements.translation.textContent = lyricSecondary || '';
        elements.playBtn.textContent = isPlaying ? '⏸' : '▶';
        if (labels.prev) elements.prevBtn.setAttribute('aria-label', labels.prev);
        if (labels.next) elements.nextBtn.setAttribute('aria-label', labels.next);
        const playLabel = isPlaying ? labels.pause : labels.play;
        if (playLabel) elements.playBtn.setAttribute('aria-label', playLabel);
        return true;
    };

    const close = () => {
        if (!pipWindow) return false;
        const active = pipWindow;
        cleanup();
        try {
            if (!active.closed && typeof active.close === 'function') {
                active.close();
            }
        } catch {
            // Ignore close errors if window was already dismissed.
        }
        return true;
    };

    const open = async (initialState = {}, { width = 340, height = 164 } = {}) => {
        if (!isDocumentPipSupported(windowImpl)) {
            return { supported: false, opened: false };
        }
        if (pipWindow && !pipWindow.closed) {
            update(initialState);
            pipWindow.focus?.();
            return { supported: true, opened: true };
        }
        try {
            const win = await windowImpl.documentPictureInPicture.requestWindow({ width, height });
            pipWindow = win;
            mountMarkup(win);
            win.addEventListener?.('pagehide', cleanup, { once: true });
            update(initialState);
            onOpenChange?.(true);
            return { supported: true, opened: true };
        } catch {
            cleanup();
            return { supported: true, opened: false };
        }
    };

    return {
        isSupported: () => isDocumentPipSupported(windowImpl),
        isOpen: () => Boolean(pipWindow && !pipWindow.closed),
        open,
        update,
        close,
    };
}
