import type Table from '../block/gfm/table';
import type TableBodyCell from '../block/gfm/table/cell';
import type TableCellContent from '../block/content/tableCell';
import type { Muya } from '../muya';
import type { ITableState } from '../state/types';
import type { Nullable } from '../types';
import { CLASS_NAMES } from '../config';
import { isKeyboardEvent, isMouseEvent } from '../utils';
import { getBlock } from '../utils/dom';

const SELECTED_CLASS = CLASS_NAMES.MU_TABLE_CELL_SELECTED;
const BORDER_TOP_CLASS = CLASS_NAMES.MU_TABLE_CELL_BORDER_TOP;
const BORDER_RIGHT_CLASS = CLASS_NAMES.MU_TABLE_CELL_BORDER_RIGHT;
const BORDER_BOTTOM_CLASS = CLASS_NAMES.MU_TABLE_CELL_BORDER_BOTTOM;
const BORDER_LEFT_CLASS = CLASS_NAMES.MU_TABLE_CELL_BORDER_LEFT;

interface ICellPosition {
    cell: TableBodyCell;
    row: number;
    column: number;
}

class TableRectSelection {
    private _table: Nullable<Table> = null;
    private _anchor: Nullable<ICellPosition> = null;
    private _focus: Nullable<ICellPosition> = null;
    private _isSelecting = false;
    private _dragEventIds: string[] = [];

    static create(muya: Muya): TableRectSelection {
        const instance = new TableRectSelection(muya);
        instance._attach();

        return instance;
    }

    constructor(private _muya: Muya) {}

    get hasSelection(): boolean {
        return this._isSelecting && this._table != null && this._anchor != null && this._focus != null;
    }

    isSingleCellSelected(): boolean {
        return this.hasSelection && this._anchor!.cell === this._focus!.cell;
    }

    isWholeTableSelected(): boolean {
        if (!this.hasSelection)
            return false;

        const minRow = Math.min(this._anchor!.row, this._focus!.row);
        const maxRow = Math.max(this._anchor!.row, this._focus!.row);
        const minColumn = Math.min(this._anchor!.column, this._focus!.column);
        const maxColumn = Math.max(this._anchor!.column, this._focus!.column);

        return (
            minRow === 0
            && minColumn === 0
            && maxRow === this._table!.rowCount - 1
            && maxColumn === this._table!.columnCount - 1
        );
    }

    selectTable(table: Table): void {
        this.clear();

        const anchorCell = table.cellAt(0, 0);
        const focusCell = table.cellAt(table.rowCount - 1, table.columnCount - 1);
        if (anchorCell == null || focusCell == null)
            return;

        this._table = table;
        this._anchor = {
            cell: anchorCell,
            row: anchorCell.rowOffset,
            column: anchorCell.columnOffset,
        };
        this._focus = {
            cell: focusCell,
            row: focusCell.rowOffset,
            column: focusCell.columnOffset,
        };
        this._isSelecting = true;
        this._freezeNativeSelection();
        this._renderHighlight();
    }

    selectWholeTable(): void {
        const table = this._table;
        if (table)
            this.selectTable(table);
    }

    selectSingleCell(cell: TableBodyCell): void {
        this.clear();

        this._table = cell.table;
        const position: ICellPosition = {
            cell,
            row: cell.rowOffset,
            column: cell.columnOffset,
        };
        this._anchor = position;
        this._focus = position;
        this._isSelecting = true;
        this._freezeNativeSelection();
        this._renderHighlight();
    }

    private _attach(): void {
        const { eventCenter, domNode } = this._muya;
        eventCenter.attachDOMEvent(domNode, 'mousedown', this._onMouseDown);
        eventCenter.attachDOMEvent(document, 'keydown', this._onKeyDown);
    }

    private _onKeyDown = (event: Event): void => {
        if (!isKeyboardEvent(event) || event.key !== 'Escape' || !this.hasSelection)
            return;

        event.preventDefault();
        event.stopPropagation();
        this.cancel();
    };

    private _onMouseDown = (event: Event): void => {
        // Right-click opens the context menu; never start a drag-select then.
        if (!isMouseEvent(event) || event.button === 2)
            return;

        const position = this._cellPositionFromEvent(event);
        if (position == null) {
            // 点击表格之外，清空选中
            this.clear();
            return;
        }

        // Shift+click: 在已有选中的基础上，把焦点移到当前单元格，形成矩形多选
        // 不重新设置 anchor，保留之前点击/拖拽的起点
        if (
            event.shiftKey
            && this._anchor != null
            && this._table === position.cell.table
            && this._anchor.cell !== position.cell
        ) {
            this._focus = position;
            this._isSelecting = true;
            this._detachDragEvents();
            this._freezeNativeSelection();
            this._renderHighlight();
            event.preventDefault();
            return;
        }

        // Any fresh interaction discards a previous frozen selection so a normal
        // caret click inside a cell behaves like plain editing again.
        this.clear();

        this._table = position.cell.table;
        this._anchor = position;
        this._focus = position;
        this._isSelecting = false;

        const { eventCenter } = this._muya;
        this._dragEventIds.push(
            eventCenter.attachDOMEvent(document, 'mousemove', this._onMouseMove),
            eventCenter.attachDOMEvent(document, 'mouseup', this._onMouseUp),
        );
    };

    private _onMouseMove = (event: Event): void => {
        if (!isMouseEvent(event) || this._anchor == null || this._table == null)
            return;

        const position = this._cellPositionFromEvent(event);
        const overSameTable
            = position != null && position.cell.table === this._table;

        // Begin selecting only once the pointer leaves the anchor cell — within
        // a single cell the user is just placing/extending a text caret.
        if (
            overSameTable
            && position.cell !== this._anchor.cell
            && !this._isSelecting
        ) {
            this._isSelecting = true;
            this._freezeNativeSelection();
        }

        if (!this._isSelecting)
            return;

        this._suppressNativeRange();

        // Off-table moves null the focus, so releasing outside the table
        // cancels the selection rather than freezing a 1×1 anchor-cell range.
        this._focus = overSameTable ? position : null;
        this._renderHighlight();
    };

    private _onMouseUp = (): void => {
        this._detachDragEvents();

        // Three end-states from a mousedown→mouseup cycle inside a table cell:
        //   1. Drag completed (_isSelecting == true, _focus != null): keep the
        //      frozen rectangle selection so copy/cut/Escape can act on it.
        //   2. Pointer released outside the table (_focus == null, set by
        //      _onMouseMove when it goes off-table): cancel everything.
        //   3. Plain click on a single cell without dragging (!_isSelecting,
        //      _focus != null): keep _anchor and _focus as a "pending anchor"
        //      so a follow-up Shift+click can extend the selection. No
        //      highlight is rendered in this state — the user just sees the
        //      normal text caret — but TableRectSelection retains the anchor
        //      pair so Shift+click later works without a separate gesture.
        if (this._focus == null)
            this.clear();
    };

    private _freezeNativeSelection(): void {
        // Focus first, THEN clear the document selection. Focusing a
        // contenteditable host creates a collapsed caret at the start of the
        // first block; clearing afterwards ensures the native caret cannot
        // receive keyboard input while a table rectangle is selected.
        this._muya.domNode.focus({ preventScroll: true });
        document.getSelection()?.removeAllRanges();
        this._muya.editor.activeContentBlock = null;
        this._muya.ui.hideAllFloatTools();
    }

    private _suppressNativeRange(): void {
        document.getSelection()?.removeAllRanges();
    }

    private _detachDragEvents(): void {
        const { eventCenter } = this._muya;
        for (const id of this._dragEventIds)
            eventCenter.detachDOMEvent(id);

        this._dragEventIds = [];
    }

    private _cellPositionFromEvent(event: MouseEvent): Nullable<ICellPosition> {
        const { target } = event;
        if (!(target instanceof Element))
            return null;

        const cellDom = target.closest('td.mu-table-cell');
        if (cellDom == null)
            return null;

        const block = getBlock(cellDom);
        if (block == null || block.blockName !== 'table.cell')
            return null;

        const cell = block as TableBodyCell;

        return {
            cell,
            row: cell.rowOffset,
            column: cell.columnOffset,
        };
    }

    /** Apply the selection class to every cell inside the anchor→focus rectangle. */
    private _renderHighlight(): void {
        this._clearHighlight();
        if (this._table == null || this._anchor == null || this._focus == null)
            return;

        const minRow = Math.min(this._anchor.row, this._focus.row);
        const maxRow = Math.max(this._anchor.row, this._focus.row);
        const minColumn = Math.min(this._anchor.column, this._focus.column);
        const maxColumn = Math.max(this._anchor.column, this._focus.column);

        for (let r = minRow; r <= maxRow; r++) {
            for (let c = minColumn; c <= maxColumn; c++) {
                const classList = this._table.cellAt(r, c)?.domNode?.classList;
                if (classList == null)
                    continue;

                classList.add(SELECTED_CLASS);
                if (r === minRow)
                    classList.add(BORDER_TOP_CLASS);
                if (c === maxColumn)
                    classList.add(BORDER_RIGHT_CLASS);
                if (r === maxRow)
                    classList.add(BORDER_BOTTOM_CLASS);
                if (c === minColumn)
                    classList.add(BORDER_LEFT_CLASS);
            }
        }
    }

    private _clearHighlight(): void {
        const dom = this._table?.domNode;
        if (dom == null)
            return;

        for (const cell of dom.querySelectorAll(`.${SELECTED_CLASS}`)) {
            cell.classList.remove(
                SELECTED_CLASS,
                BORDER_TOP_CLASS,
                BORDER_RIGHT_CLASS,
                BORDER_BOTTOM_CLASS,
                BORDER_LEFT_CLASS,
            );
        }
    }

    /**
     * The selected rectangle as an `ITableState` sub-table, or `null` when there
     * is no frozen selection. The clipboard serializes this to GFM markdown.
     */
    getStateForCopy(): Nullable<ITableState> {
        if (!this.hasSelection)
            return null;

        return this._table!.getSubTableState(
            this._anchor!.row,
            this._anchor!.column,
            this._focus!.row,
            this._focus!.column,
        );
    }

    /**
     * Empty every selected cell's text and re-render it, keeping the frozen
     * selection. Returns whether any cell actually had content to clear — the
     * caller uses that to drive the two-stage keyboard delete (first press
     * clears, second press removes structure). Each cleared cell is re-rendered
     * via `update()`; setting `.text` alone only patches state, so without this
     * the non-anchor cells would keep their stale DOM.
     */
    emptySelectedCells(): boolean {
        if (!this.hasSelection)
            return false;

        const minRow = Math.min(this._anchor!.row, this._focus!.row);
        const maxRow = Math.max(this._anchor!.row, this._focus!.row);
        const minColumn = Math.min(this._anchor!.column, this._focus!.column);
        const maxColumn = Math.max(this._anchor!.column, this._focus!.column);

        let hadContent = false;
        for (let r = minRow; r <= maxRow; r++) {
            for (let c = minColumn; c <= maxColumn; c++) {
                const content = this._table!.cellAt(r, c)?.firstChild;
                if (content && content.isContent() && content.text !== '') {
                    hadContent = true;
                    content.text = '';
                    content.update();
                }
            }
        }

        return hadContent;
    }

    clearSelectedCells(): void {
        if (!this.hasSelection)
            return;

        const anchorContent = this._anchor!.cell.firstChild;
        this.emptySelectedCells();
        this.clear();
        if (anchorContent && anchorContent.isContent())
            anchorContent.setCursor(0, 0, true);
    }

    /**
     * The content block of the single currently selected cell, or null when
     * the frozen selection spans multiple cells.
     */
    getSingleCellContent(): Nullable<TableCellContent> {
        if (!this.isSingleCellSelected())
            return null;

        const cell = this._anchor?.cell;
        const content = cell?.firstChild;
        return content?.isContent() ? content as TableCellContent : null;
    }

    /**
     * Cancel a frozen rectangle selection (Escape) and restore a normal caret
     * at the end of the anchor cell.
     */
    cancel(): void {
        if (!this.hasSelection)
            return;

        const cell = this._anchor?.cell ?? this._focus?.cell;
        const content = cell?.firstChild;
        this.clear();

        if (content?.isContent()) {
            const offset = content.text.length;
            content.setCursor(offset, offset, true);
        }
    }

    /** Discard the frozen selection and remove every highlight class. */
    clear(): void {
        this._clearHighlight();
        this._table = null;
        this._anchor = null;
        this._focus = null;
        this._isSelecting = false;
    }
}

export default TableRectSelection;
