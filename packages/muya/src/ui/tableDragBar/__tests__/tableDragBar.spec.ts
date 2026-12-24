// @vitest-environment happy-dom
import type { Muya } from '../../../muya';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EventCenter from '../../../event';
import { TableDragBar } from '..';

// P1-5: a press on the table drag bar schedules a 300ms drag start. Releasing
// the mouse outside the bar used to leave that timer alive (the delayed drag
// then attached document listeners), and releasing on the bar after the timer
// fired was swallowed by the container's mouseup handler (document listeners
// and `_dragInfo` stayed behind, so a later ordinary mouseup reordered rows /
// columns). These tests cover both release paths.

interface ITableDragBarView {
    container: HTMLElement | null;
    destroy: () => void;
    _mouseTimer: ReturnType<typeof setTimeout> | null;
    _dragInfo: unknown;
    _dragEventIds: string[];
    _isDragTableBar: boolean;
    _dropScheduled: boolean;
    _block: unknown;
    _barType: 'bottom' | 'right' | null;
    _startDrag: (event: Event) => void;
    _docMousemove: (event: Event) => void;
    _docMouseup: (event: Event) => void;
    _switchTableData: () => void;
}

interface ISession {
    muya: Muya;
    bar: ITableDragBarView;
    eventCenter: EventCenter;
    domNode: HTMLElement;
    wrapper: HTMLElement;
}

const sessions: ISession[] = [];

function makeFakeMuya() {
    const eventCenter = new EventCenter();
    const domNode = document.createElement('div');
    const wrapper = document.createElement('div');
    wrapper.appendChild(domNode);
    document.body.appendChild(wrapper);
    const muya = { eventCenter, domNode } as unknown as Muya;

    return { muya, eventCenter, domNode, wrapper };
}

function bootBar(): ISession {
    const { muya, eventCenter, domNode, wrapper } = makeFakeMuya();
    const bar = new TableDragBar(muya) as unknown as ITableDragBarView;
    const session = { muya, bar, eventCenter, domNode, wrapper };
    sessions.push(session);
    return session;
}

// The drag-bar code reads a real table DOM (rows / cells / client sizes). A
// minimal one-row table is enough to build `_dragInfo`; `_switchTableData` is
// spied in the tests so no real block tree is required.
function attachFakeTable(bar: ITableDragBarView) {
    const tableEl = document.createElement('table');
    const rowEl = document.createElement('tr');
    rowEl.append(document.createElement('td'), document.createElement('td'));
    tableEl.appendChild(rowEl);

    bar._block = {
        row: { offset: () => 0 },
        table: {
            firstChild: { domNode: tableEl },
            offset: () => 0,
        },
    };
    bar._barType = 'bottom';
}

function fireMouse(target: EventTarget, type: string, init: MouseEventInit = {}) {
    const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        ...init,
    });
    // happy-dom's MouseEvent does not expose the `x`/`y` accessors that
    // `isMouseEvent` (`'x' in event`) checks; add them for synthetic events.
    if (!('x' in event))
        Object.defineProperty(event, 'x', { value: init.clientX ?? 0, configurable: true });
    if (!('y' in event))
        Object.defineProperty(event, 'y', { value: init.clientY ?? 0, configurable: true });

    target.dispatchEvent(event);
    return event;
}

afterEach(() => {
    while (sessions.length) {
        const { muya, bar, domNode, wrapper } = sessions.pop()!;
        bar.destroy();
        muya.eventCenter.detachAllDomEvents();
        domNode.remove();
        wrapper.remove();
    }
    vi.restoreAllMocks();
});

describe('TableDragBar — releasing a press must not leak drag state', () => {
    it('cancels the pending 300ms drag timer when mouseup lands outside the bar', () => {
        vi.useFakeTimers();
        try {
            const { bar, eventCenter } = bootBar();
            attachFakeTable(bar);
            const startDragSpy = vi
                .spyOn(bar, '_startDrag')
                .mockImplementation(() => {});

            fireMouse(bar.container!, 'mousedown', { clientX: 10, clientY: 10 });
            expect(bar._mouseTimer).not.toBeNull();

            fireMouse(document.body, 'mouseup');

            expect(bar._mouseTimer).toBeNull();
            vi.advanceTimersByTime(400);
            expect(startDragSpy).not.toHaveBeenCalled();
            expect(bar._dragInfo).toBeNull();
            expect(bar._dragEventIds).toHaveLength(0);
            // No phantom drag attached document mousemove listeners.
            expect(
                eventCenter.events.some(
                    event => event.target === document && event.event === 'mousemove',
                ),
            ).toBe(false);
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('ends a started drag when mouseup lands on the bar and detaches document listeners', () => {
        vi.useFakeTimers();
        try {
            const { bar, eventCenter } = bootBar();
            attachFakeTable(bar);
            const switchSpy = vi
                .spyOn(bar, '_switchTableData')
                .mockImplementation(() => {});

            fireMouse(bar.container!, 'mousedown', { clientX: 10, clientY: 10 });
            vi.advanceTimersByTime(300);
            expect(bar._dragInfo).not.toBeNull();
            expect(bar._dragEventIds.length).toBeGreaterThan(0);

            // Move past the 5px threshold so the drag is active.
            fireMouse(document, 'mousemove', { clientX: 80, clientY: 10 });
            expect(bar._isDragTableBar).toBe(true);

            // Release ON the bar itself; the container's mouseup handler must
            // not swallow the cleanup.
            fireMouse(bar.container!, 'mouseup', { clientX: 80, clientY: 10 });

            expect(bar._dragEventIds).toHaveLength(0);
            expect(
                eventCenter.events.some(
                    event => event.target === document && event.event === 'mousemove',
                ),
            ).toBe(false);

            // A second mouseup during the drop animation must not schedule a
            // second reorder.
            fireMouse(bar.container!, 'mouseup', { clientX: 80, clientY: 10 });
            vi.advanceTimersByTime(300);
            expect(switchSpy).toHaveBeenCalledTimes(1);
            expect(bar._dragInfo).toBeNull();
            expect(bar._isDragTableBar).toBe(false);
            expect(bar._dropScheduled).toBe(false);

            // A later ordinary mouseup must not reorder rows / columns either.
            fireMouse(document, 'mouseup', { clientX: 80, clientY: 10 });
            vi.advanceTimersByTime(300);
            expect(switchSpy).toHaveBeenCalledTimes(1);
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('cleans up a drag that started but never crossed the move threshold', () => {
        vi.useFakeTimers();
        try {
            const { bar, eventCenter } = bootBar();
            attachFakeTable(bar);
            const switchSpy = vi
                .spyOn(bar, '_switchTableData')
                .mockImplementation(() => {});

            fireMouse(bar.container!, 'mousedown', { clientX: 10, clientY: 10 });
            vi.advanceTimersByTime(300);
            expect(bar._dragInfo).not.toBeNull();

            fireMouse(bar.container!, 'mouseup', { clientX: 10, clientY: 10 });

            expect(bar._dragInfo).toBeNull();
            expect(bar._isDragTableBar).toBe(false);
            expect(bar._dragEventIds).toHaveLength(0);
            expect(
                eventCenter.events.some(
                    event => event.target === document && event.event === 'mousemove',
                ),
            ).toBe(false);

            vi.advanceTimersByTime(300);
            expect(switchSpy).not.toHaveBeenCalled();
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('lets a new bar click during the drop animation cancel its press timer and open the menu', () => {
        vi.useFakeTimers();
        try {
            const { bar, eventCenter } = bootBar();
            attachFakeTable(bar);
            const switchSpy = vi
                .spyOn(bar, '_switchTableData')
                .mockImplementation(() => {});
            const barMenu = vi.fn();
            eventCenter.subscribe('muya-table-bar', barMenu);

            // Finish one drag release; its 300ms drop animation is still
            // pending while `_dragInfo` remains set.
            fireMouse(bar.container!, 'mousedown', { clientX: 10, clientY: 10 });
            vi.advanceTimersByTime(300);
            fireMouse(document, 'mousemove', { clientX: 80, clientY: 10 });
            fireMouse(bar.container!, 'mouseup', { clientX: 80, clientY: 10 });
            const startDragSpy = vi
                .spyOn(bar, '_startDrag')
                .mockImplementation(() => {});

            // A fresh quick click on the bar must still cancel its own timer
            // and open the row/column menu instead of being mistaken for the
            // still-animating drag.
            fireMouse(bar.container!, 'mousedown', { clientX: 10, clientY: 10 });
            expect(bar._mouseTimer).not.toBeNull();
            fireMouse(bar.container!, 'mouseup', { clientX: 10, clientY: 10 });

            expect(bar._mouseTimer).toBeNull();
            expect(barMenu).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(300);
            expect(switchSpy).toHaveBeenCalledTimes(1);
            expect(startDragSpy).not.toHaveBeenCalled();
            expect(bar._dragInfo).toBeNull();
        }
        finally {
            vi.useRealTimers();
        }
    });
});
