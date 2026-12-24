// @vitest-environment happy-dom

import type { Muya } from '../../muya';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLASS_NAMES } from '../../config';
import { Muya as MuyaClass } from '../../muya';

// P0-7: the document-level image-selection keydown handler must not treat
// keystrokes aimed at an input / textarea / select (or at any floating tool
// layer) as image shortcuts. Otherwise typing Backspace/Delete/Space in the
// image-edit popover deletes or previews the image being edited.

const bootedMuyas: Muya[] = [];
let originalVersion: string | undefined;
let hadVersion = false;

beforeEach(() => {
    hadVersion = 'MUYA_VERSION' in window;
    originalVersion = window.MUYA_VERSION;
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedMuyas.length)
        bootedMuyas.pop()!.destroy();
    document.body.innerHTML = '';
    if (hadVersion)
        window.MUYA_VERSION = originalVersion as string;
    else
        delete (window as Partial<Window>).MUYA_VERSION;
});

function bootMuya(markdown: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new MuyaClass(host, {
        markdown,
    } as ConstructorParameters<typeof MuyaClass>[1]);
    muya.init();
    bootedMuyas.push(muya);
    return muya;
}

function bootImage(src: string): { muya: Muya; img: HTMLImageElement } {
    const muya = bootMuya(`![alt](${src})`);
    const wrapper = muya.domNode.querySelector<HTMLElement>(
        `span.${CLASS_NAMES.MU_INLINE_IMAGE}`,
    )!;
    const container = wrapper.querySelector<HTMLElement>(
        `.${CLASS_NAMES.MU_IMAGE_CONTAINER}`,
    )!;
    // The async image-load path never resolves under happy-dom; inject the
    // <img> the renderer would have produced.
    const img = document.createElement('img');
    img.setAttribute('src', src);
    container.appendChild(img);
    return { muya, img };
}

function selectImage(img: HTMLImageElement): void {
    img.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
}

function dispatchKeys(target: EventTarget, keys: string[]): KeyboardEvent[] {
    return keys.map((key) => {
        const event = new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
        });
        target.dispatchEvent(event);
        return event;
    });
}

describe('ImageSelection — document keydown ignores form controls and floating layers', () => {
    it.each(['input', 'textarea', 'select'])(
        'does not delete or preview when the keydown target is a %s',
        (tag) => {
            const src = 'https://example.com/pic.png';
            const { muya, img } = bootImage(src);
            selectImage(img);
            const preview = vi.fn();
            muya.on('preview-image', preview);

            const target = document.createElement(tag) as HTMLElement;
            document.body.appendChild(target);
            target.focus();

            const events = dispatchKeys(target, ['Backspace', 'Delete', ' ']);

            expect(events.every(event => !event.defaultPrevented)).toBe(true);
            expect(preview).not.toHaveBeenCalled();
            expect(muya.editor.selection.type).toBe('image');
            expect(muya.editor.selection.image).not.toBeNull();
        },
    );

    it('does not delete or preview when the keydown target is inside a floating layer', () => {
        const src = 'https://example.com/pic.png';
        const { muya, img } = bootImage(src);
        selectImage(img);
        const preview = vi.fn();
        muya.on('preview-image', preview);

        const floatWrapper = document.createElement('div');
        floatWrapper.classList.add('mu-float-wrapper', 'mu-image-selector-wrapper');
        const button = document.createElement('button');
        floatWrapper.appendChild(button);
        document.body.appendChild(floatWrapper);
        button.focus();

        const events = dispatchKeys(button, ['Backspace', 'Delete', ' ']);

        expect(events.every(event => !event.defaultPrevented)).toBe(true);
        expect(preview).not.toHaveBeenCalled();
        expect(muya.editor.selection.type).toBe('image');
        expect(muya.editor.selection.image).not.toBeNull();
    });

    it('still handles the shortcut when the target is not an input or floating layer', () => {
        const src = 'https://example.com/pic.png';
        const { muya, img } = bootImage(src);
        selectImage(img);

        const event = new KeyboardEvent('keydown', {
            key: 'Backspace',
            bubbles: true,
            cancelable: true,
        });
        document.dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expect(muya.editor.selection.image).toBeNull();
    });
});
