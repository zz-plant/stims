/**
 * The Textures pane: the texture-sampling surface of the compiled preset.
 * Every external sampler gets a row with the bundled texture file the
 * engine will bind and a preview of that file; the built-in samplers (frame
 * buffers, blur passes, noise) fold into a collapsed group below, so the
 * external bindings stay the picture instead of the noise.
 *
 * Previews are plain `<img>` tags at the same `/textures/<file>` URLs the
 * engine loads its three.js textures from (`resolveTextureUrl`) — no new
 * asset pipeline, and the browser cache the renderer already primed serves
 * the swatches.
 */
import {
  BUNDLED_TEXTURE_OPTIONS,
  getTextureSlotOverride,
  loadCustomImageFromFile,
  resetTextureSlotOverride,
  setBundledSlotOverride,
  setCustomImageSlotOverride,
  subscribeTextureOverrides,
} from '../custom-texture-manager.ts';
import { resolveTextureUrl } from '../feedback-texture-utils.ts';
import {
  collectMilkdropTextureBindings,
  type MilkdropTextureBinding,
  type MilkdropTextureBindings,
} from '../texture-bindings.ts';
import type { MilkdropEditorSessionState } from '../types';
import type { DockTabBadge } from './editor-dock-tabs.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';

export type TexturesPaneOptions = {
  /**
   * The backend the stage is rendering with right now, or null when the
   * panel's caller cannot tell. A texture file sampled as a volume differs
   * between backends (WebGL slices a bundled 2D atlas, WebGPU reads a native
   * 3D volume), so the pane says which view it is showing rather than
   * guessing. The noise volumes are the same on both.
   */
  getActiveBackend?: () => 'webgl' | 'webgpu' | null;
};

export class TexturesPane {
  readonly element: HTMLElement;
  private headline: HTMLElement;
  private hint: HTMLElement;
  private list: HTMLElement;
  private internal: HTMLDetailsElement;
  private internalLabel: HTMLElement;
  private internalList: HTMLElement;
  private tab: DockTabBadge | null = null;
  private lastBindings: MilkdropTextureBindings | null = null;
  private unsubscribeOverrides: (() => void) | null = null;

  constructor(
    _host: EditorPaneHost,
    private readonly options: TexturesPaneOptions = {},
  ) {
    this.element = document.createElement('div');
    this.headline = document.createElement('p');
    this.headline.className = 'stims-editor__texture-headline';
    this.hint = document.createElement('p');
    this.hint.className = 'stims-editor__hint';
    this.list = document.createElement('div');
    this.list.className = 'stims-editor__textures';
    this.list.setAttribute('role', 'list');
    this.internal = document.createElement('details');
    this.internal.className = 'stims-editor__texture-internal';
    this.internalLabel = document.createElement('summary');
    this.internalList = document.createElement('div');
    this.internalList.className = 'stims-editor__texture-internal-list';
    this.internalList.setAttribute('role', 'list');
    this.internal.append(this.internalLabel, this.internalList);
    this.element.append(this.headline, this.hint, this.list, this.internal);

    this.unsubscribeOverrides = subscribeTextureOverrides(() => {
      this.paint(this.lastBindings);
    });
  }

  /** The dock tab, which counts the external bindings. */
  bindTab(tab: DockTabBadge) {
    this.tab = tab;
  }

  update(state: MilkdropEditorSessionState) {
    const compiled = state.latestCompiled;
    if (!compiled) {
      this.paint(null);
      return;
    }
    this.paint(collectMilkdropTextureBindings(compiled.ir));
  }

  private paint(bindings: MilkdropTextureBindings | null) {
    this.lastBindings = bindings;
    const external = bindings?.external ?? [];
    const internal = bindings?.internal ?? [];
    this.headline.textContent =
      external.length === 0
        ? 'No external textures.'
        : external.length === 1
          ? '1 external texture.'
          : `${external.length} external textures.`;
    this.paintHint();
    this.list.replaceChildren(
      ...external.map((binding) => this.buildExternalRow(binding)),
    );
    this.internal.hidden = internal.length === 0;
    this.internalLabel.textContent = `Built-in samplers · ${internal.length}`;
    this.internalList.replaceChildren(
      ...internal.map((binding) => this.buildInternalRow(binding)),
    );
    this.tab?.setCount(external.length, 'muted');
  }

  private paintHint() {
    const backend = this.options.getActiveBackend?.() ?? null;

    // The external rows name real files both backends bind identically;
    // only the volume reads differ, so the hint qualifies just those.
    const backendSentence =
      backend === 'webgpu'
        ? 'WebGPU is active; a file sampled as a volume is read in 3D.'
        : backend === 'webgl'
          ? 'WebGL is active; a file sampled as a volume is read as slices of a flat atlas.'
          : 'Resolutions are the WebGL baseline; on WebGPU, a file sampled as a volume is read in 3D instead of as atlas slices.';
    this.hint.textContent = `Each sampler is shown with the bundled texture file the engine loads for it. ${backendSentence}`;
  }

  /** One external binding: preview, name, resolved file, sample mode, custom override controls. */
  private buildExternalRow(binding: MilkdropTextureBinding): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__texture-row';
    row.setAttribute('role', 'listitem');

    const override = getTextureSlotOverride(binding.name);
    const file = override ? override.fileName : binding.textureFile;

    const swatch = document.createElement('img');
    swatch.className = 'stims-editor__texture-swatch';
    if (override) {
      swatch.src = override.previewUrl;
      swatch.alt = override.fileName;
    } else if (file) {
      swatch.src = resolveTextureUrl(file);
      swatch.alt = file;
    } else {
      swatch.hidden = true;
    }

    const main = document.createElement('div');
    main.className = 'stims-editor__texture-main';

    const nameLine = document.createElement('p');
    nameLine.className = 'stims-editor__texture-name';
    const name = document.createElement('code');
    name.textContent = binding.name;
    nameLine.append(name);

    if (file) {
      const arrow = document.createElement('span');
      arrow.className = 'stims-editor__texture-file';
      arrow.textContent = file;
      nameLine.appendChild(arrow);
    }

    if (override) {
      const badge = document.createElement('span');
      badge.className = 'stims-editor__texture-override-badge';
      badge.textContent = `${override.dimensions.width}×${override.dimensions.height} · ${override.format}`;
      nameLine.appendChild(badge);
    }

    const notes = document.createElement('p');
    notes.className = 'stims-editor__texture-notes';
    notes.textContent = this.describeExternal(binding);
    main.append(nameLine, notes);

    const actions = document.createElement('div');
    actions.className = 'stims-editor__texture-actions';

    const select = document.createElement('select');
    select.className = 'stims-editor__texture-select';
    select.setAttribute('aria-label', `Remap ${binding.name}`);

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = `Default (${binding.textureFile || 'none'})`;
    select.appendChild(defaultOpt);

    for (const bundled of BUNDLED_TEXTURE_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = bundled.file;
      opt.textContent = `${bundled.label}`;
      if (
        override?.source === 'bundled' &&
        override.fileName === bundled.file
      ) {
        opt.selected = true;
      }
      select.appendChild(opt);
    }

    select.addEventListener('change', () => {
      if (select.value) {
        setBundledSlotOverride(binding.name, select.value);
      } else {
        resetTextureSlotOverride(binding.name);
      }
    });
    actions.appendChild(select);

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const chosen = fileInput.files?.[0];
      if (chosen) {
        await this.handleFileUpload(binding.name, chosen);
      }
    });
    actions.appendChild(fileInput);

    const uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'stims-editor__texture-btn';
    // The file is read in this browser and never leaves it; "Upload" read
    // as a transfer somewhere.
    uploadBtn.textContent = 'Use an image from this device…';
    uploadBtn.title =
      'Pick a PNG or JPEG for this slot; it stays in this browser';
    uploadBtn.addEventListener('click', () => {
      fileInput.click();
    });
    actions.appendChild(uploadBtn);

    if (override) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'stims-editor__texture-btn';
      resetBtn.textContent = 'Remove image';
      resetBtn.title = "Go back to the preset's own texture for this slot";
      resetBtn.addEventListener('click', () => {
        resetTextureSlotOverride(binding.name);
      });
      actions.appendChild(resetBtn);
    }

    main.append(actions);
    row.append(swatch, main);

    row.addEventListener('dragover', (event) => {
      event.preventDefault();
      row.dataset.dragOver = 'true';
    });
    row.addEventListener('dragleave', () => {
      delete row.dataset.dragOver;
    });
    row.addEventListener('drop', async (event) => {
      event.preventDefault();
      delete row.dataset.dragOver;
      const dropped = event.dataTransfer?.files?.[0];
      if (dropped) {
        await this.handleFileUpload(binding.name, dropped);
      }
    });

    return row;
  }

  private async handleFileUpload(
    samplerName: string,
    file: File,
  ): Promise<void> {
    try {
      const result = await loadCustomImageFromFile(file);
      setCustomImageSlotOverride(
        samplerName,
        result.image,
        file.name,
        result.format,
        result.previewUrl,
      );
    } catch (error) {
      console.error('[stims] Failed to load custom texture image', error);
    }
  }

  dispose() {
    this.unsubscribeOverrides?.();
    this.unsubscribeOverrides = null;
  }

  private describeExternal(binding: MilkdropTextureBinding): string {
    const notes: string[] = [];
    if (binding.aliased && binding.canonical) {
      notes.push(`alias of sampler_${binding.canonical}`);
    }
    if (binding.substitute) {
      notes.push('no bundled match; closest substitute');
    }
    if (binding.random) {
      notes.push('re-picked from the bundled pool at every preset load');
    }
    if (binding.volume) {
      notes.push('3D volume sample');
    }
    if (binding.filter) notes.push(binding.filter);
    if (binding.wrap) notes.push(binding.wrap);
    return notes.join(' · ');
  }

  /** One built-in sampler: name and what it reads, no preview. */
  private buildInternalRow(binding: MilkdropTextureBinding): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__texture-builtin-row';
    row.setAttribute('role', 'listitem');
    const name = document.createElement('code');
    name.textContent = binding.name;
    const label = document.createElement('span');
    const detail = binding.textureFile
      ? `${binding.target} (${binding.textureFile})`
      : (binding.target ?? '');
    label.textContent = ` ${detail}`;
    if (binding.volume) {
      label.dataset.volume = 'true';
    }
    row.append(name, label);
    return row;
  }
}
