// @vitest-environment happy-dom
import type { Muya } from '../../../muya';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLASS_NAMES } from '../../../config';
import { Muya as MuyaClass } from '../../../muya';
import { ImageEditTool } from '..';

// P0-7 end-to-end: with an image selected, typing Backspace/Delete/Space in
// the focused image-edit inputs must keep the image alive and must not emit
// `preview-image`. The input keydown handlers also stop propagation so the
// document-level image shortcuts never see these editing keys.

const bootedMuyas: Muya[] = [];
const editTools: ImageEditTool[] = [];
let originalVersion: string | undefined;
let hadVersion = false;

beforeEach(() => {
    hadVersion = 'MUYA_VERSION' in window;
    originalVersion = window.MUYA_VERSION;
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (editTools.length)
        editTools.pop()!.destroy();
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
    const img = document.createElement('img');
    img.setAttribute('src', src);
    container.appendChild(img);
    return { muya, img };
}

async function openImageEditor(muya: Muya, img: HTMLImageElement) {
    img.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    const wrapper = img.closest<HTMLElement>(
        `span.${CLASS_NAMES.MU_INLINE_IMAGE}`,
    )!;
    const block = muya.editor.scrollPage!.firstContentInDescendant()!;
    const tool = new ImageEditTool(muya);
    editTools.push(tool);
    muya.eventCenter.emit('muya-image-selector', {
        block,
        reference: wrapper,
        imageInfo: {
            imageId: 'image-id',
            token: {
                attrs: {
                    alt: 'alt',
                    src: img.getAttribute('src') ?? '',
                    title: '',
                },
            },
        },
    });
    // ImageEditTool.show/render are deferred through a setTimeout(0).
    await new Promise(resolve => setTimeout(resolve, 0));
    return tool;
}

describe('ImageEditTool — editing keys stay inside the image fields', () => {
    it('keeps the image and does not preview for Backspace/Delete/Space in src/alt/title', async () => {
        const src = 'https://example.com/pic.png';
        const { muya, img } = bootImage(src);
        const preview = vi.fn();
        muya.on('preview-image', preview);

        const tool = await openImageEditor(muya, img);
        expect(muya.editor.selection.type).toBe('image');

        // Switch to full mode so alt/src/title inputs are all rendered.
        const toggle = tool.container!.querySelector<HTMLElement>(
            'span.description a',
        )!;
        toggle.dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true }),
        );
        const fields = ['alt', 'src', 'title'].map(
            name => tool.container!.querySelector<HTMLInputElement>(`input.${name}`)!,
        );
        expect(fields.every(Boolean)).toBe(true);

        const documentKeydown = vi.fn();
        document.addEventListener('keydown', documentKeydown);
        try {
            for (const field of fields) {
                field.focus();
                for (const key of ['Backspace', 'Delete', ' ']) {
                    const event = new KeyboardEvent('keydown', {
                        key,
                        bubbles: true,
                        cancelable: true,
                    });
                    field.dispatchEvent(event);
                    // The input still performs its native editing action.
                    expect(event.defaultPrevented).toBe(false);
                }
            }
        }
        finally {
            document.removeEventListener('keydown', documentKeydown);
        }

        // Image-edit inputs stop propagation; the document-level image
        // shortcuts never receive these editing keys.
        expect(documentKeydown).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        expect(muya.editor.selection.type).toBe('image');
        expect(muya.editor.selection.image).not.toBeNull();
    });
});
