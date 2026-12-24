// @vitest-environment happy-dom

import type Content from '../../../base/content';
import type Table from '..';
import type TableBodyCell from '../cell';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../../../muya';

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

function bootMuya(markdown: string, options: Record<string, unknown> = {}): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new Muya(host, { markdown, ...options } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function tableCells(muya: Muya): Content[] {
    const out: Content[] = [];
    const visit = (block: {
        constructor: { blockName?: string };
        children?: { forEach: (cb: (b: unknown) => void) => void };
    }) => {
        if (block.constructor.blockName === 'table.cell.content')
            out.push(block as unknown as Content);
        block.children?.forEach(b => visit(b as typeof block));
    };
    visit(muya.editor.scrollPage as unknown as Parameters<typeof visit>[0]);
    return out;
}

function cellContentByText(muya: Muya, text: string): Content {
    const cell = tableCells(muya).find(c => c.text === text);
    if (!cell)
        throw new Error(`cell not found: ${text}`);
    return cell;
}

function paragraphByText(muya: Muya, text: string): Content | undefined {
    let found: Content | undefined;
    muya.editor.scrollPage!.depthFirstTraverse((node) => {
        if (found == null && node.isContent() && (node as Content).text === text)
            found = node as Content;
    });
    return found;
}

function firstTable(muya: Muya): Table {
    return muya.editor.scrollPage!.firstContentInDescendant()!.closestBlock('table') as Table;
}

function keyEvent(key: string, extra: Record<string, unknown> = {}): KeyboardEvent {
    return {
        key,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...extra,
    } as unknown as KeyboardEvent;
}

function flush(): Promise<void> {
    return new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
}

describe('table boundary deletion safety', () => {
    it('Backspace at the start of a LEADING non-empty table does not delete the table', async () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n');
        const firstCell = tableCells(muya)[0];
        muya.editor.activeContentBlock = firstCell;
        firstCell.setCursor(0, 0, true);

        firstCell.backspaceHandler(keyEvent('Backspace'));
        await flush();

        const state = muya.getState();
        expect(state[0].name).toBe('table');
        expect(muya.getMarkdown()).toContain('abc');
        expect(muya.getMarkdown()).toContain('jkl');
    });

    it('Delete at the end of the last table cell does not absorb the following paragraph', async () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n\nAfter paragraph.\n');
        const lastCell = cellContentByText(muya, 'jkl');
        muya.editor.activeContentBlock = lastCell;
        lastCell.setCursor(lastCell.text.length, lastCell.text.length, true);

        lastCell.deleteHandler(keyEvent('Delete'));
        await flush();

        expect(cellContentByText(muya, 'jkl').text).toBe('jkl');
        expect(paragraphByText(muya, 'After paragraph.')?.text).toBe('After paragraph.');
        expect(muya.getMarkdown()).not.toContain('jklAfter');
    });

    it('Backspace at the start of a paragraph after a table does not merge into the cell', async () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n\nAfter paragraph.\n');
        const para = paragraphByText(muya, 'After paragraph.')!;
        muya.editor.activeContentBlock = para;
        para.setCursor(0, 0, true);

        para.backspaceHandler(keyEvent('Backspace'));
        await flush();

        expect(cellContentByText(muya, 'jkl').text).toBe('jkl');
        expect(paragraphByText(muya, 'After paragraph.')?.text).toBe('After paragraph.');
        expect(muya.getMarkdown()).not.toContain('jklAfter');
    });
});

describe('frozen table selection is exclusive', () => {
    it('Selection.getSelection() returns null while a table rectangle is active', () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n');
        const cell = firstTable(muya).cellAt(0, 0) as TableBodyCell;
        muya.editor.selection.table.selectSingleCell(cell);

        expect(muya.editor.selection.table.hasSelection).toBe(true);
        expect(muya.editor.selection.type).toBe('table');
        expect(muya.editor.selection.getSelection()).toBeNull();
    });

    it('Escape clears the rectangle and restores a cell caret', () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n');
        const table = firstTable(muya);
        muya.editor.selection.table.selectTable(table);

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const cursor = tableCells(muya)[0].getCursor();

        expect(muya.editor.selection.table.hasSelection).toBe(false);
        expect(cursor).not.toBeNull();
        expect(cursor!.start.offset).toBe(tableCells(muya)[0].text.length);
    });

    it('Shift+click inside the same cell does not create a 1x1 rectangle', () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n');
        const table = firstTable(muya);
        const cell = table.cellAt(0, 0) as TableBodyCell;
        const node = (cell.firstChild as { domNode: HTMLElement }).domNode;

        node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: true }));
        node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, shiftKey: true }));

        expect(muya.editor.selection.table.hasSelection).toBe(false);
    });

    it('single-cell paste replaces the selected cell; multi-cell paste cancels', async () => {
        const muya = bootMuya('| abc | def |\n| --- | --- |\n| ghi | jkl |\n', {
            clipboardText: async () => 'PASTED',
        });
        const table = firstTable(muya);
        const cell = table.cellAt(0, 0) as TableBodyCell;

        muya.editor.selection.table.selectSingleCell(cell);
        await muya.editor.clipboard.pasteAsPlainText();
        await flush();
        expect(cellContentByText(muya, 'PASTED').text).toBe('PASTED');

        muya.editor.selection.table.selectTable(table);
        await muya.editor.clipboard.pasteAsPlainText();
        await flush();
        expect(muya.getMarkdown()).toContain('| PASTED | def |');
        expect(muya.editor.selection.table.hasSelection).toBe(true);
    });
});
