import type { VNode } from 'snabbdom';
import type Format from '../../block/base/format';
import type { Muya } from '../../index';
import type { ImageToken } from '../../inlineRenderer/types';
import type { IImagePathSuggestion } from '../imagePicker';
import type { IBaseOptions } from '../types';
import { EVENT_KEYS, isWin, URL_REG } from '../../config';
import { getUniqueId, isHTMLInputElement, isKeyboardEvent } from '../../utils';

import { query } from '../../utils/dom';
import { getImageInfo, getImageSrc } from '../../utils/image';
import { h, patch } from '../../utils/snabbdom';
import BaseFloat from '../baseFloat';
import { ImagePathPicker } from '../imagePicker';
import './index.css';

/**
 * Image state interface containing source, alt text, title
 * and the insert mode (path reference vs embedded base64 data URI).
 */
interface IState {
    /** Image source URL or file path */
    src: string;
    /** Image alternative text */
    alt: string;
    /** Image title */
    title: string;
    /**
     * How the image should be inserted into the markdown source:
     *
     * - `'path'` (default): keep as a path/URL reference — the embedder's
     *   `imageAction` runs its normal upload/copy-to-folder/keep-path flow.
     * - `'base64'`: embed the image as a `data:` URL directly — the embedder
     *   converts the local file (or already-encoded bitmap) to a base64 data
     *   URI and writes that URI as the final src.
     *
     * Pasted images pass `'base64'` by default per the product requirement; the
     * image-edit tool starts at `'path'` and lets the user pick per insert.
     */
    insertMode: 'path' | 'base64';
}

/**
 * Image edit tool options
 */
type Options = {
    /** Custom image path picker function (one-shot native file dialog) */
    imagePathPicker?: () => Promise<string | null>;
    /**
     * Local image path autocomplete hook. Given the current src input value,
     * returns a list of path suggestions to show in the floating
     * {@link ImagePathPicker}, typically backed by a filesystem directory
     * listing.
     */
    imagePathAutoComplete?: (src: string) => Promise<IImagePathSuggestion[]>;
    /** Image upload action handler */
    imageAction?: (state: IState) => Promise<string>;
} & IBaseOptions;

/** Default float options for image edit tool */
const defaultOptions = {
    placement: 'bottom' as const,
    offsetOptions: {
        mainAxis: 0,
        crossAxis: 0,
        alignmentAxis: 0,
    },
    showArrow: false,
};

/** File protocol prefix length for Windows */
const FILE_PROTOCOL_WIN_LENGTH = 8;
/** File protocol prefix length for other platforms */
const FILE_PROTOCOL_LENGTH = 7;

/**
 * Image edit tool for editing image source, alt text and title
 * Provides a float UI to edit image properties with optional file picker and upload support
 */
export class ImageEditTool extends BaseFloat {
    public override options: Options;
    static pluginName = 'imageSelector';
    public override capturesContentKeydown = true;

    /** Previous virtual node for patching */
    private _oldVNode: VNode | null = null;

    /** Current image information including token and ID */
    private _imageInfo: {
        token: ImageToken;
        imageId: string;
    } | null = null;

    /** The block containing the image */
    private _block: Format | null = null;

    /** Monotonic counter used to drop out-of-order imagePathAutoComplete responses */
    private _autoCompleteSeq = 0;

    /** Current editing state */
    private _state: IState = {
        alt: '',
        src: '',
        title: '',
        insertMode: 'path',
    };

    /** Active tab: file picker ("select") or link/path input ("link") */
    private _tab: 'select' | 'link' = 'link';

    /** Whether the link tab shows the alt and title inputs as well as src */
    private _isFullMode = false;

    /** Container element for the image selector */
    private _imageSelectorContainer: HTMLDivElement
        = document.createElement('div');

    /**
     * Create image edit tool instance
     * @param muya - Muya editor instance
     * @param options - Tool options including image picker and upload handler
     */
    constructor(muya: Muya, options: Options = { ...defaultOptions }) {
        const name = 'mu-image-selector';
        super(muya, name, Object.assign({}, defaultOptions, options));
        this.options = Object.assign({}, defaultOptions, options);
        this.container!.appendChild(this._imageSelectorContainer);
        this.floatBox!.classList.add('mu-image-selector-wrapper');
        this.listen();
    }

    /**
     * Listen to image selector events
     * Handles showing/hiding the tool and initializing state from image info
     */
    override listen() {
        super.listen();
        const { eventCenter } = this.muya;
        eventCenter.on('muya-image-selector', ({ block, reference, imageInfo }) => {
            if (!reference) {
                this.hide();
                return;
            }

            this._block = block;
            Object.assign(this._state, imageInfo.token.attrs);

            // Remove file protocol prefix for local file paths to enable autocomplete
            this._normalizeFileProtocol();

            this._imageInfo = imageInfo;
            this.show(reference);
            this._render();

            // Auto focus and select the src input for quick editing
            this._focusSrcInput();
        });
    }

    /**
     * Normalize file/asset protocol in image source
     * Removes `file://`, `file:///`, `asset://localhost/`, or
     * `http://asset.localhost/` prefix for local paths
     */
    private _normalizeFileProtocol() {
        const { src } = this._state;
        if (!src)
            return;

        // Tauri asset protocol (macOS/Linux): `asset://localhost/<encoded-path>`
        const assetMatch = /^asset:\/\/localhost\//i.exec(src);
        if (assetMatch) {
            this._state.src = decodeURIComponent(src.substring(assetMatch[0].length));
            return;
        }

        // Tauri asset protocol (Windows): `http://asset.localhost/<encoded-path>`
        const assetHttpMatch = /^http:\/\/asset\.localhost\//i.exec(src);
        if (assetHttpMatch) {
            this._state.src = decodeURIComponent(src.substring(assetHttpMatch[0].length));
            return;
        }

        if (!/^file:\/\//.test(src))
            return;

        const protocolLen = isWin && /^file:\/\/\//.test(src)
            ? FILE_PROTOCOL_WIN_LENGTH
            : FILE_PROTOCOL_LENGTH;

        this._state.src = src.substring(protocolLen);
    }

    /**
     * Focus and select the src input element
     */
    private _focusSrcInput() {
        const input = this.container ? query<HTMLInputElement>('input.src', this.container) : null;
        if (input) {
            // Force the value — when reopening the tool snabbdom may skip the
            // value prop (the user dirtied the DOM input between renders).
            input.value = this._state.src;
            input.focus();
            input.select();
        }
    }

    /**
     * Handle input change for an editable image field (src / alt / title).
     * `insertMode` is intentionally excluded — it is toggled via the radio
     * change handler in `_renderInsertMode`, never through this input handler.
     * @param event - Input event
     * @param type - Which image field the input edits
     */
    private _inputHandler(event: Event, type: 'src' | 'alt' | 'title') {
        if (!isHTMLInputElement(event.target))
            return;
        this._state[type] = event.target.value;
    }

    /**
     * Keep image-selection shortcuts from interpreting keys typed in an image
     * field. Backspace/Delete/Space must retain their native input behavior
     * (deleting characters / inserting a space) while not bubbling to the
     * document-level image shortcuts, which would otherwise delete or preview
     * the image currently being edited. Enter is handled explicitly by the
     * field-specific keydown handlers.
     */
    private _stopImageShortcutPropagation(event: Event) {
        if (!isKeyboardEvent(event))
            return;

        const { key } = event;
        if (
            key === EVENT_KEYS.Backspace
            || key === EVENT_KEYS.Delete
            || key === ' '
            || key === EVENT_KEYS.Space
        ) {
            // Do not preventDefault: the input still needs the key to move the
            // caret / delete a character / insert a space.
            event.stopPropagation();
        }
    }

    /**
     * Switch the active tab and re-render.
     * @param tab - Tab to activate
     */
    private _tabClick(tab: 'select' | 'link') {
        this._tab = tab;
        this._render();
    }

    /**
     * Toggle between simple (src only) and full (alt + src + title) mode.
     */
    private _toggleMode() {
        this._isFullMode = !this._isFullMode;
        this._render();
    }

    /**
     * Handle keydown on the alt / title inputs — Enter confirms the change.
     * @param event - Keyboard event
     */
    private _handleKeyDown(event: Event) {
        if (!isKeyboardEvent(event))
            return;
        this._stopImageShortcutPropagation(event);
        if (event.key === EVENT_KEYS.Enter) {
            event.stopPropagation();
            this._handleConfirm();
        }
    }

    /**
     * Locate the floating image-path picker if it is currently open.
     * Plugins are registered privately on Muya, so we resolve the instance via
     * the shared `ui.shownFloat` registry (the same pattern tableColumnToolbar
     * uses to find the format picker). Returns null when the picker plugin is
     * not registered or not currently shown.
     */
    private _getOpenImagePathPicker(): ImagePathPicker | null {
        for (const tool of this.muya.ui.shownFloat) {
            if (tool instanceof ImagePathPicker && tool.status)
                return tool;
        }
        return null;
    }

    /**
     * Handle keydown on the src input.
     * When the autocomplete picker is open, arrow keys / Tab / Enter drive the
     * picker (navigate + choose) instead of confirming. Otherwise Enter
     * confirms the change.
     * @param event - Keyboard event
     */
    private _handleSrcKeyDown(event: Event) {
        if (!isKeyboardEvent(event))
            return;
        this._stopImageShortcutPropagation(event);

        const picker = this._getOpenImagePathPicker();
        if (!picker) {
            if (event.key === EVENT_KEYS.Enter) {
                event.stopPropagation();
                this._handleConfirm();
            }
            return;
        }

        switch (event.key) {
            case EVENT_KEYS.ArrowUp:
                event.preventDefault();
                // Stop the editor's BaseScrollFloat keydown handler (bound on
                // muya.domNode) from also stepping the picker — otherwise the
                // active item advances twice per keypress.
                event.stopPropagation();
                picker.step('previous');
                break;

            case EVENT_KEYS.ArrowDown:
            case EVENT_KEYS.Tab:
                event.preventDefault();
                event.stopPropagation();
                picker.step('next');
                break;

            case EVENT_KEYS.Enter:
                event.preventDefault();
                event.stopPropagation();
                if (picker.activeItem)
                    picker.selectItem(picker.activeItem);
                break;

            default:
                break;
        }
    }

    /**
     * Handle keyup on the src input.
     * Re-queries the `imagePathAutoComplete` hook (debounced via the browser's
     * natural keystroke cadence) and dispatches `muya-image-picker` so the
     * floating picker refreshes its suggestions. Navigation keys are ignored so
     * they don't re-trigger a fetch while the user is moving through the list.
     * @param event - Keyboard event
     */
    private async _handleSrcKeyUp(event: Event) {
        if (!isKeyboardEvent(event) || !this.options.imagePathAutoComplete)
            return;

        const { key } = event;
        if (
            key === EVENT_KEYS.ArrowUp
            || key === EVENT_KEYS.ArrowDown
            || key === EVENT_KEYS.Tab
            || (key === EVENT_KEYS.Enter
                && !this._state.src.endsWith('/')
                && !this._state.src.endsWith('\\'))
        ) {
            return;
        }

        const { eventCenter } = this.muya;
        const value = this._state.src;
        const reference = this.container
            ? query<HTMLInputElement>('input.src', this.container)
            : null;

        // Write the chosen suggestion back into the src input. The new value is
        // the directory portion of the current path plus the chosen basename.
        const cb = (item: IImagePathSuggestion) => {
            if (!reference)
                return;

            const { text } = item;
            // Derive the directory prefix from the CURRENT input value — the
            // user may have kept typing after the suggestions were fetched, so
            // the value captured on keyup can be stale.
            const current = reference.value;
            let basePath = '';
            const pathSep = current.match(/(?:\/|\\)[^/\\]*$/);
            if (pathSep && pathSep[0])
                basePath = current.substring(0, pathSep.index! + 1);

            const newValue = basePath + text;
            const len = newValue.length;
            reference.value = newValue;
            this._state.src = newValue;
            reference.focus();
            reference.setSelectionRange(len, len);
        };

        // Guard against out-of-order resolution: if the user types again before
        // a slower earlier request resolves, drop the stale response.
        const seq = ++this._autoCompleteSeq;
        const list = value ? await this.options.imagePathAutoComplete(value) : [];
        if (seq !== this._autoCompleteSeq)
            return;
        eventCenter.emit('muya-image-picker', { reference, list, cb });
    }

    /**
     * Confirm and apply image changes
     */
    private _handleConfirm() {
        return this._replaceImageAsync(this._state);
    }

    /**
     * Replace image asynchronously
     * Handles two scenarios:
     * 1. Direct replacement: when src is a URL with `path` mode, or no
     *    `imageAction` is provided — the src is written verbatim.
     * 2. Upload/embed flow: when `insertMode` is `'base64'`, or `'path'` with a
     *    local src and `imageAction` is available — `imageAction` resolves to
     *    the final src (path after upload/copy, or a `data:` URI for base64).
     * @param param - Image state object
     * @param param.alt - Image alt text
     * @param param.src - Image source (local path or URL)
     * @param param.title - Image title
     * @param param.insertMode - `'path'` keeps the reference, `'base64'`
     *   embeds as a data URI
     */
    private _replaceImageAsync = async ({ alt, src, title, insertMode }: IState) => {
        // No source provided, just hide
        if (!src) {
            this.hide();
            return;
        }
        // No imageAction: write the src verbatim. The insertMode flag is moot —
        // there is no embedder to convert to base64 — so we skip the upload
        // path entirely.
        if (!this.options.imageAction) {
            this._replaceImageDirect(alt, src, title);
            return;
        }
        // 'path' mode with a remote URL: nothing to upload/embed, write directly.
        if (insertMode === 'path' && URL_REG.test(src)) {
            this._replaceImageDirect(alt, src, title);
            return;
        }

        // Either 'base64' mode (embedder converts to data URI) or 'path' mode
        // with a local src (embedder runs its upload/copy-to-folder flow).
        await this._replaceImageWithUpload(alt, src, title, insertMode);
    };

    /**
     * Replace image directly without upload
     * Only replaces if values have changed
     */
    private _replaceImageDirect(alt: string, src: string, title: string) {
        const { alt: oldAlt, src: oldSrc, title: oldTitle } = this._imageInfo!.token.attrs;

        // Only update if something changed
        if (alt !== oldAlt || src !== oldSrc || title !== oldTitle) {
            this._block!.replaceImage(this._imageInfo!, { alt, src, title });
        }

        this.hide();
    }

    /**
     * Replace image with upload flow
     * Shows loading state, calls `imageAction` (with the `insertMode` flag so
     * the embedder can choose between path-reference and base64 embedding), then
     * replaces the placeholder with the resolved src.
     */
    private async _replaceImageWithUpload(
        alt: string,
        src: string,
        title: string,
        insertMode: 'path' | 'base64',
    ) {
        // Create unique ID for loading state
        const loadingId = `loading-${getUniqueId()}`;

        // Show loading state
        this._block!.replaceImage(this._imageInfo!, {
            alt: loadingId,
            src,
            title,
        });
        this.hide();

        // Hand off to the embedder. `insertMode` tells it whether to run its
        // normal path/upload pipeline (`'path'`) or to convert the image to a
        // base64 data URI (`'base64'`) and return that as the final src.
        const uploadedSrc = await this.options.imageAction!({ src, title, alt, insertMode });

        // Store local path mapping if available
        const { src: localPath } = getImageSrc(src);
        if (localPath) {
            this.muya.editor.inlineRenderer.renderer.urlMap.set(uploadedSrc, localPath);
        }

        // Find and update the image element
        const imageWrapper = query<HTMLElement>(
            `span[data-id=${loadingId}]`,
            this.muya.domNode,
        );

        if (imageWrapper) {
            const imageInfo = getImageInfo(imageWrapper);
            this._block!.replaceImage(imageInfo, {
                alt,
                src: uploadedSrc,
                title,
            });
        }
    }

    /**
     * Hide the tool and dismiss the autocomplete picker alongside it so a
     * confirm/close never leaves a dangling suggestions dropdown.
     */
    override hide() {
        const picker = this._getOpenImagePathPicker();
        if (picker)
            picker.hide();
        super.hide();
    }

    /**
     * Handle click on the "Choose Image" button in the select tab.
     * Opens the one-shot native file picker and applies the chosen path with
     * the current insert mode (path / base64).
     */
    private async _handleSelectButtonClick() {
        if (!this.options.imagePathPicker) {
            console.warn('You need to add a imagePathPicker option');
            return;
        }

        const path = await this.options.imagePathPicker();
        // User cancelled the file picker — do nothing.
        if (!path) {
            return;
        }
        const { alt, title, insertMode } = this._state;
        return this._replaceImageAsync({ alt, title, src: path, insertMode });
    }

    /**
     * Render the tab header (Select / Embed link).
     */
    private _renderHeader(): VNode {
        const { i18n } = this.muya;
        const tabs: { label: string; value: 'select' | 'link' }[] = [
            { label: i18n.t('Select'), value: 'select' },
            { label: i18n.t('Embed link'), value: 'link' },
        ];

        const children = tabs.map((tab) => {
            const selector = this._tab === tab.value ? 'li.active' : 'li';
            return h(selector, [
                h(
                    'span',
                    { on: { click: () => this._tabClick(tab.value) } },
                    tab.label,
                ),
            ]);
        });

        return h('ul.header', children);
    }

    /**
     * Render the "Select" tab body: a Choose Image button and a tip.
     */
    private _renderSelectBody(): VNode[] {
        const { i18n } = this.muya;
        return [
            h(
                'button.role-button.select',
                { on: { click: () => this._handleSelectButtonClick() } },
                i18n.t('Choose Image'),
            ),
            h('span.description', i18n.t('Choose image from your computer.')),
        ];
    }

    /**
     * Render the "Embed link" tab body: the input container (src, plus alt and
     * title in full mode), the Embed button and the simple/full mode hint.
     */
    private _renderLinkBody(): VNode[] {
        const { i18n } = this.muya;
        const { alt, src, title } = this._state;

        const altInput = h('input.alt', {
            props: { placeholder: i18n.t('Alt text'), value: alt },
            on: {
                input: (event: Event) => this._inputHandler(event, 'alt'),
                paste: (event: Event) => this._inputHandler(event, 'alt'),
                keydown: (event: Event) => this._handleKeyDown(event),
            },
        });
        const srcInput = h('input.src', {
            props: { placeholder: i18n.t('Image link or local path'), value: src },
            on: {
                input: (event: Event) => this._inputHandler(event, 'src'),
                paste: (event: Event) => this._inputHandler(event, 'src'),
                keydown: (event: Event) => this._handleSrcKeyDown(event),
                keyup: (event: Event) => this._handleSrcKeyUp(event),
            },
        });
        const titleInput = h('input.title', {
            props: { placeholder: i18n.t('Image title'), value: title },
            on: {
                input: (event: Event) => this._inputHandler(event, 'title'),
                paste: (event: Event) => this._inputHandler(event, 'title'),
                keydown: (event: Event) => this._handleKeyDown(event),
            },
        });

        const inputWrapper = this._isFullMode
            ? h('div.input-container', [altInput, srcInput, titleInput])
            : h('div.input-container', [srcInput]);

        const embedButton = h(
            'button.role-button.link',
            { on: { click: () => this._handleConfirm() } },
            i18n.t('Embed Image'),
        );

        const bottomDes = h('span.description', [
            h('span', `${i18n.t('Paste web image or local image path. Use')} `),
            h(
                'a',
                { on: { click: () => this._toggleMode() } },
                `${this._isFullMode ? i18n.t('simple mode') : i18n.t('full mode')}.`,
            ),
        ]);

        return [inputWrapper, embedButton, bottomDes];
    }

    /**
     * Render the insert-mode radio group shown at the bottom of both tabs.
     * Lets the user choose whether the image is written to the markdown source
     * as a path reference (`'path'`) or as a base64 `data:` URI (`'base64'`).
     */
    private _renderInsertMode(): VNode {
        const { i18n } = this.muya;
        const { insertMode } = this._state;

        const makeOption = (value: 'path' | 'base64', label: string): VNode => h(
            'label.insert-mode-option',
            {
                on: {
                    // Bind click on <label> so clicking either the radio
                    // circle OR the text <span> triggers the toggle.
                    // BaseFloat's floatBox click handler calls
                    // `preventDefault()` on every bubbling click, which
                    // cancels the browser's native radio-toggle behavior.
                    // Our handler fires first (label is deeper in the DOM
                    // than floatBox), so we update state and defer
                    // `_render()` to the next macrotask — after Chromium
                    // rolls back the native `checked` property.
                    click: () => {
                        this._state.insertMode = value;
                        setTimeout(() => {
                            this._render();
                        }, 0);
                    },
                },
            },
            [
                h('input', {
                    props: {
                        type: 'radio',
                        name: 'mu-insert-mode',
                        value,
                        checked: insertMode === value,
                    },
                }),
                h('span', label),
            ],
        );

        return h('div.insert-mode', [
            makeOption('path', i18n.t('Insert as path')),
            makeOption('base64', i18n.t('Insert as Base64')),
        ]);
    }

    /**
     * Render the image edit tool UI as a tabbed selector matching the legacy
     * ImageSelector: a header (Select / Embed link), the active tab body, and
     * a shared insert-mode radio group pinned at the bottom.
     */
    private _render() {
        const { _oldVNode: oldVNode, _imageSelectorContainer: imageSelectorContainer } = this;

        const body = this._tab === 'select'
            ? this._renderSelectBody()
            : this._renderLinkBody();

        const vnode = h('div', [
            this._renderHeader(),
            h('div.image-select-body', body),
            this._renderInsertMode(),
        ]);

        patch(oldVNode || imageSelectorContainer, vnode);
        this._oldVNode = vnode;
    }
}
