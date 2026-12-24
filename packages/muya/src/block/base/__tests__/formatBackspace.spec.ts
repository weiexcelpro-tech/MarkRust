// @vitest-environment happy-dom

import type Format from '../format';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Muya } from '../../../muya';

// Coverage for `Format.backspaceHandler` at inline-format boundaries.
//
// The caret may land inside an invisible markdown delimiter because markers
// are rendered at zero width (`**strong**` -> caret can report raw offsets
// 4..14). Backspace there must delete the previous VISIBLE character while
// keeping the markdown delimiters balanced. Deleting a marker character
// (the old Firefox workaround behavior) corrupts the markup and drops the
// formatting the user is looking at.
//
// Offsets here are in RAW markdown-text coordinates: the active content block
// renders its markdown source with hidden markers, and `setCursor`/`getCursor`
// round-trip against the same string the handler scans.
//
// The handler owns marker-boundary deletions (preventDefault + text rewrite).
// For ordinary visible-text offsets it defers to the browser's native
// Backspace so the contenteditable's own undo/IME handling still runs.

const bootedHosts: HTMLElement[] = [];
let originalVersion: string | undefined;
let hadVersion = false;

beforeEach(() => {
    hadVersion = 'MUYA_VERSION' in window;
    originalVersion = window.MUYA_VERSION;
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedHosts.length)
        bootedHosts.pop()!.remove();
    document.getSelection()?.removeAllRanges();
    if (hadVersion)
        window.MUYA_VERSION = originalVersion as string;
    else
        delete (window as Partial<Window>).MUYA_VERSION;
});

function bootMuya(markdown: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new Muya(host, { markdown } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function caretInFirstBlock(muya: Muya, offset: number): Format {
    const content = muya.editor.scrollPage!.firstContentInDescendant() as unknown as Format;
    muya.editor.activeContentBlock = content as never;
    content.setCursor(offset, offset, true);
    return content;
}

function pressBackspace(content: Format): Event {
    const event = new Event('keydown', { cancelable: true });
    content.backspaceHandler(event);
    return event;
}

describe('format.backspaceHandler — closing delimiter keeps markup intact', () => {
    it('just-outside `**`: deletes the last visible char, not a `*`', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 14);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo **stron**');
        expect(content.text).not.toContain('**strong*');
        expect(content.getCursor()!.start.offset).toBe(11);
        expect(event.defaultPrevented).toBe(true);
    });

    it('between the two closing `*`: also deletes the last visible char', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 13);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo **stron**');
        expect(content.getCursor()!.start.offset).toBe(11);
        expect(event.defaultPrevented).toBe(true);
    });

    it('just-inside the closing `**` (before the close): defers to browser default', () => {
        // The native caret is after the content; the browser removes `g`.
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 12);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo **strong**');
        expect(content.getCursor()!.start.offset).toBe(12);
        expect(event.defaultPrevented).toBe(false);
    });
});

describe('format.backspaceHandler — opening delimiter keeps markup intact', () => {
    it('inside the opening `**`: deletes the previous visible char', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 5);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo**strong**');
        expect(content.getCursor()!.start.offset).toBe(3);
        expect(event.defaultPrevented).toBe(true);
    });

    it('at the start of visible content: deletes the previous visible char', () => {
        // Chromium reports the caret at the start of the `<strong>` text as raw
        // offset 6 (after the hidden opening `**`). Backspace must not delete
        // those hidden markers.
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 6);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo**strong**');
        expect(content.getCursor()!.start.offset).toBe(3);
        expect(event.defaultPrevented).toBe(true);
    });
});

describe('format.backspaceHandler — single-char em markers', () => {
    it('just-outside the closing `*`: deletes the last visible char', () => {
        const content = caretInFirstBlock(bootMuya('foo *em*\n'), 8);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo *e*');
        expect(content.getCursor()!.start.offset).toBe(6);
        expect(event.defaultPrevented).toBe(true);
    });

    it('inside the opening `*`: deletes the previous visible char', () => {
        const content = caretInFirstBlock(bootMuya('foo *em*\n'), 5);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo*em*');
        expect(content.getCursor()!.start.offset).toBe(3);
        expect(event.defaultPrevented).toBe(true);
    });
});

describe('format.backspaceHandler — inline code / link / nested markers', () => {
    it('inline code end: deletes the last code char, not the closing backtick', () => {
        const content = caretInFirstBlock(bootMuya('foo `code`\n'), 10);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo `cod`');
        expect(content.getCursor()!.start.offset).toBe(8);
        expect(event.defaultPrevented).toBe(true);
    });

    it('link end: deletes the last anchor char, not the closing syntax', () => {
        const content = caretInFirstBlock(bootMuya('foo [abc](https://x)\n'), 19);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo [ab](https://x)');
        expect(content.getCursor()!.start.offset).toBe(7);
        expect(event.defaultPrevented).toBe(true);
    });

    it('nested strong+em end: skips both closing marker pairs', () => {
        const content = caretInFirstBlock(bootMuya('**foo *bar***\n'), 13);
        const event = pressBackspace(content);

        expect(content.text).toBe('**foo *ba***');
        expect(content.getCursor()!.start.offset).toBe(9);
        expect(event.defaultPrevented).toBe(true);
    });
});

describe('format.backspaceHandler — visible-text boundaries', () => {
    it('caret at start of text (offset 0): leaves content untouched', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 0);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo **strong**');
        expect(content.getCursor()!.start.offset).toBe(0);
    });

    it('caret one char into leading text: trims that text char', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 1);
        const event = pressBackspace(content);

        expect(content.text).toBe('oo **strong**');
        expect(content.getCursor()!.start.offset).toBe(0);
        expect(event.defaultPrevented).toBe(true);
    });

    it('caret mid-run off any marker boundary: defers to browser default', () => {
        const content = caretInFirstBlock(bootMuya('foo **strong**\n'), 8);
        const event = pressBackspace(content);

        expect(content.text).toBe('foo **strong**');
        expect(content.getCursor()!.start.offset).toBe(8);
        expect(event.defaultPrevented).toBe(false);
    });
});
