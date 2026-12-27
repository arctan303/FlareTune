const SINGLE_ROW_HEIGHT = 18;
const BILINGUAL_ROW_HEIGHT = 36;

export function hasInlineTranslation(line) {
    if (typeof line?.text !== 'string') return false;
    const parts = line.text.split('\n').map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) return false;
    const originalHasHan = /[\u3400-\u9fff]/.test(parts[0]);
    const translatedHasHan = /[\u3400-\u9fff]/.test(parts.slice(1).join(' '));
    return translatedHasHan && !originalHasHan;
}

export function resolvePlayerBarLineContent(line, allowTranslation = false) {
    const rawText = typeof line?.text === 'string' ? line.text : '';
    const textLines = rawText.split('\n');
    const explicitTranslation = typeof line?.translation === 'string' ? line.translation.trim() : '';

    if (allowTranslation) {
        if (explicitTranslation) {
            return {
                primaryText: textLines[0] || '...',
                translationText: explicitTranslation,
                hasTranslation: true,
            };
        }
        if (hasInlineTranslation(line)) {
            const parts = rawText.split('\n').map((part) => part.trim()).filter(Boolean);
            return {
                primaryText: parts[0] || '...',
                translationText: parts.slice(1).join(' '),
                hasTranslation: true,
            };
        }
    }

    const displayText = textLines.length > 1
        ? `${textLines[0]} ${textLines[1]}`.trim()
        : (textLines[0] || '');
    return {
        primaryText: displayText || '...',
        translationText: '',
        hasTranslation: false,
    };
}

export function getPlayerBarLyricLayout({
    translationEnabled,
    canTranslate = true,
    lyrics,
    currentLyricIndex,
}) {
    const safeLyrics = Array.isArray(lyrics) ? lyrics : [];
    const allowTranslation = Boolean(canTranslate && translationEnabled);
    const rowHeights = safeLyrics.map((line) => (
        resolvePlayerBarLineContent(line, allowTranslation).hasTranslation
            ? BILINGUAL_ROW_HEIGHT
            : SINGLE_ROW_HEIGHT
    ));
    const offsets = new Array(safeLyrics.length + 1);
    offsets[0] = 0;
    for (let index = 0; index < safeLyrics.length; index += 1) {
        offsets[index + 1] = offsets[index] + rowHeights[index];
    }

    const hasTranslation = rowHeights.some((height) => height === BILINGUAL_ROW_HEIGHT);
    const isBilingual = allowTranslation && hasTranslation;
    const numericIndex = Math.max(0, Number(currentLyricIndex) || 0);
    const clampedIndex = safeLyrics.length > 0
        ? Math.min(numericIndex, safeLyrics.length - 1)
        : 0;
    const rowHeight = rowHeights[clampedIndex] ?? SINGLE_ROW_HEIGHT;
    const translateY = safeLyrics.length === 0
        ? 0
        : numericIndex < safeLyrics.length
            ? offsets[numericIndex]
            : offsets[safeLyrics.length] + (numericIndex - safeLyrics.length) * SINGLE_ROW_HEIGHT;

    return {
        isBilingual,
        rowHeight,
        rowHeights,
        offsets,
        translateY,
    };
}
