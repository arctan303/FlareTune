import test from 'node:test';
import assert from 'node:assert/strict';
import { getPlayerBarLyricLayout, resolvePlayerBarLineContent } from './playerBarLyrics.js';

const bilingualLyrics = [
    { text: 'First', translation: '第一句' },
    { text: 'Second', translation: '第二句' },
];

test('player bar scrolls independent original/translation rows as one 36px unit', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: bilingualLyrics,
        currentLyricIndex: 1,
    }), {
        isBilingual: true,
        rowHeight: 36,
        rowHeights: [36, 36],
        offsets: [0, 36, 72],
        translateY: 36,
    });
});

test('player bar detects inline newline translation for 36px layout', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: [{ text: 'First\n第一句' }, { text: 'Second\n第二句' }],
        currentLyricIndex: 1,
    }), {
        isBilingual: true,
        rowHeight: 36,
        rowHeights: [36, 36],
        offsets: [0, 36, 72],
        translateY: 36,
    });
});

test('player bar disables bilingual layout when translationEnabled is false', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: false,
        lyrics: bilingualLyrics,
        currentLyricIndex: 1,
    }), {
        isBilingual: false,
        rowHeight: 18,
        rowHeights: [18, 18],
        offsets: [0, 18, 36],
        translateY: 18,
    });
});

test('untranslated lyrics retain 18px rows', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: [{ text: 'Only original' }],
        currentLyricIndex: 2,
    }), {
        isBilingual: false,
        rowHeight: 18,
        rowHeights: [18],
        offsets: [0, 18],
        translateY: 36,
    });
});

test('mixed translated and untranslated rows use per-line heights and cumulative offsets', () => {
    const partialLyrics = [
        { text: 'Translated', translation: '已翻译' },
        { text: 'Original only' },
    ];
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: partialLyrics,
        currentLyricIndex: 1,
    }), {
        isBilingual: true,
        rowHeight: 18,
        rowHeights: [36, 18],
        offsets: [0, 36, 54],
        translateY: 36,
    });
});

test('capsule keeps the original single-row queue preview when the song has no translation switch', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        canTranslate: false,
        translationEnabled: true,
        lyrics: bilingualLyrics,
        currentLyricIndex: 1,
    }), {
        isBilingual: false,
        rowHeight: 18,
        rowHeights: [18, 18],
        offsets: [0, 18, 36],
        translateY: 18,
    });
});

test('same-language newline lyrics stay on one row instead of treating the second original line as translation', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: [{ text: 'First\nSecond' }, { text: 'Third\nFourth' }],
        currentLyricIndex: 1,
    }), {
        isBilingual: false,
        rowHeight: 18,
        rowHeights: [18, 18],
        offsets: [0, 18, 36],
        translateY: 18,
    });
});

test('an untranslated leading row collapses to 18px while subsequent translated rows stay 36px', () => {
    const mixedLyrics = [
        { text: '(Instrumental)' },
        { text: 'First', translation: '第一句' },
        { text: 'Second', translation: '第二句' },
    ];
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: mixedLyrics,
        currentLyricIndex: 0,
    }), {
        isBilingual: true,
        rowHeight: 18,
        rowHeights: [18, 36, 36],
        offsets: [0, 18, 54, 90],
        translateY: 0,
    });
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: mixedLyrics,
        currentLyricIndex: 1,
    }), {
        isBilingual: true,
        rowHeight: 36,
        rowHeights: [18, 36, 36],
        offsets: [0, 18, 54, 90],
        translateY: 18,
    });
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: mixedLyrics,
        currentLyricIndex: 2,
    }), {
        isBilingual: true,
        rowHeight: 36,
        rowHeights: [18, 36, 36],
        offsets: [0, 18, 54, 90],
        translateY: 54,
    });
});

test('whitespace-only translation is treated as untranslated (18px)', () => {
    assert.deepEqual(getPlayerBarLyricLayout({
        translationEnabled: true,
        lyrics: [
            { text: 'First', translation: '   ' },
            { text: 'Second', translation: '第二句' },
        ],
        currentLyricIndex: 0,
    }), {
        isBilingual: true,
        rowHeight: 18,
        rowHeights: [18, 36],
        offsets: [0, 18, 54],
        translateY: 0,
    });
});

test('resolvePlayerBarLineContent handles explicit, whitespace, inline CJK, same-language newline, and disabled translation', () => {
    assert.deepEqual(
        resolvePlayerBarLineContent({ text: 'Hello', translation: ' 你好 ' }, true),
        { primaryText: 'Hello', translationText: '你好', hasTranslation: true },
    );
    assert.deepEqual(
        resolvePlayerBarLineContent({ text: 'Hello', translation: '   ' }, true),
        { primaryText: 'Hello', translationText: '', hasTranslation: false },
    );
    assert.deepEqual(
        resolvePlayerBarLineContent({ text: 'Hello\n你好' }, true),
        { primaryText: 'Hello', translationText: '你好', hasTranslation: true },
    );
    assert.deepEqual(
        resolvePlayerBarLineContent({ text: 'First\nSecond' }, true),
        { primaryText: 'First Second', translationText: '', hasTranslation: false },
    );
    assert.deepEqual(
        resolvePlayerBarLineContent({ text: 'Hello', translation: '你好' }, false),
        { primaryText: 'Hello', translationText: '', hasTranslation: false },
    );
});
