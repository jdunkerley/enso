<script setup lang="ts">
import ActionButton from '@/components/ActionButton.vue'
import CodeMirrorRoot from '@/components/CodeMirrorRoot.vue'
import { useBlockTypeDropdown } from '@/components/MarkdownEditor/blockTypeDropdown'
import { ensoMarkdown, useMarkdownFormatting } from '@/components/MarkdownEditor/codemirror'
import type { BlockType } from '@/components/MarkdownEditor/codemirror/formatting'
import {
  insertPlaceholder,
  replaceablePlaceholders,
  replacePlaceholder,
} from '@/components/MarkdownEditor/codemirror/placeholder'
import { useFormatActions } from '@/components/MarkdownEditor/formatActions'
import SelectionDropdown from '@/components/SelectionDropdown.vue'
import VueHostRender, { VueHostInstance } from '@/components/VueHostRender.vue'
import { type StartedUpload, useAsyncResources } from '@/providers/asyncResources'
import { useCurrentProjectResourceContext } from '@/providers/asyncResources/context'
import { type AnyUploadSource, selectResourceFiles } from '@/providers/asyncResources/upload'
import { useText } from '$/providers/text'
import { useCodeMirror, useEditorFocus } from '@/util/codemirror'
import { highlightStyle } from '@/util/codemirror/highlight'
import { useLinkTitles } from '@/util/codemirror/links'
import { Vec2 } from '@/util/data/vec2'
import { useToast } from '@/util/toast'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { drawSelection, EditorView } from '@codemirror/view'
import { type ComponentInstance, computed, useCssModule, useTemplateRef, watch } from 'vue'

const {
  toolbar = true,
  teleportToolbarTo,
  readonly = false,
  extensions = [],
  contentTestId,
  scrollerTestId,
  editorReadyCallback = () => {},
} = defineProps<{
  toolbar?: boolean
  teleportToolbarTo?: HTMLElement | string | undefined
  readonly?: boolean | undefined
  /**
   * Additional extensions. This prop is read only during setup, and extensions are not refreshed
   * afterwards!
   */
  extensions?: Extension | undefined
  contentTestId?: string | undefined
  scrollerTestId?: string | undefined
  /**
   * A callback called when CodeMirror is set up, passing {@link EditorView}. It is called in this
   * component's setup, allowing creating watches bound to the editor view (that's why its not
   * defined as signal)
   */
  editorReadyCallback?: ((view: EditorView) => void) | undefined
}>()
defineOptions({ inheritAttrs: false })

const resourceContext = useCurrentProjectResourceContext()
const res = useAsyncResources(true)

async function selectAndUpload() {
  const files = await selectResourceFiles()
  if (files.ok) handleUpload(files.value)
}

const uploadErrorToast = useToast.error()

function handleUpload(source: AnyUploadSource): boolean {
  if (!res) return false
  const uploads = res.uploadResources(source, resourceContext)
  if (uploads.length == 0) return false

  const coords = source instanceof DragEvent ? new Vec2(source.clientX, source.clientY) : undefined
  insertStartedUploads(uploads, coords)
  return true
}

async function insertStartedUploads(uploads: Promise<StartedUpload>[], coords: Vec2 | undefined) {
  const selection = editorView.state.selection.main
  let from = coords ? editorView.posAtCoords(coords, false) : selection.from
  let to = coords ? from : selection.to

  for (const upload of uploads) {
    const placeholderText = `\n![]()\n`
    const placeholder = insertPlaceholder(editorView, from, to, placeholderText)
    // Set next placeholder insert position right after this one.
    from = to = from + placeholderText.length

    upload.then((result) => {
      // Once the upload metadata is known, fill in the placeholder.
      if (result.ok) {
        const { filename, resourceUrl, complete } = result.value
        const safeAltText = filename.replace(/\.([^.]+)$/, '').replace(/[[\]]/g, '_')

        const uploadText = `\n![${safeAltText}](${resourceUrl}?uploading)\n`
        const finalText = `\n![${safeAltText}](${resourceUrl})\n`

        replacePlaceholder(editorView, placeholder, uploadText, false)
        complete.then(() => replacePlaceholder(editorView, placeholder, finalText))
      } else {
        replacePlaceholder(editorView, placeholder, '')
        uploadErrorToast.reportError(result.error)
      }
    })
  }
}

const { getText } = useText()
const vueHost = new VueHostInstance()
const editorRoot = useTemplateRef<ComponentInstance<typeof CodeMirrorRoot>>('editorRoot')
const { editorView, setExtraExtensions } = useCodeMirror(editorRoot, {
  extensions: [
    drawSelection(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    EditorView.lineWrapping,
    // The editor is a textbox; screen readers need its name.
    EditorView.contentAttributes.of({ 'aria-label': getText('docs') }),
    highlightStyle(useCssModule()),
    ensoMarkdown({ customClipboardAction: handleUpload, customDropAction: handleUpload }),
    replaceablePlaceholders,
    extensions,
  ],
  readonly: () => readonly,
  vueHost: () => vueHost,
  lineMode: 'multi',
  contentTestId,
  scrollerTestId,
  // Using `useEditorFocus` instead.
  disableDeselectOnBlur: true,
})

useLinkTitles(editorView, { readonly: () => readonly })

const { focused, focusHandlers } = useEditorFocus(editorView)
watch(focused, (focused) => {
  if (!focused && !editorView.state.selection.main.empty) {
    editorView.dispatch({
      selection: {
        anchor: editorView.state.selection.main.from,
        head: editorView.state.selection.main.from,
      },
    })
  }
})
const editing = computed(() => !readonly && focused.value)

const formatting = useMarkdownFormatting(editorView)
const { actions, formatBindings } = useFormatActions({
  formatting,
  readonly,
  editing,
  uploadImage: selectAndUpload,
})
setExtraExtensions([formatBindings])

editorReadyCallback(editorView)

const blockType = computed({
  get: () => formatting.blockType.value ?? 'Unknown',
  set: (value) => formatting.blockType.set(value as BlockType),
})
const blockTypeDropdown = useBlockTypeDropdown({ blockType, actions })

defineExpose({
  editorView,
})
</script>

<template>
  <div class="MarkdownEditorRoot" @dragover.prevent>
    <Teleport v-if="toolbar" :disabled="teleportToolbarTo == null" :to="teleportToolbarTo">
      <div class="toolbar" @pointerdown.prevent>
        <SelectionDropdown v-if="blockTypeDropdown" v-bind="blockTypeDropdown" />
        <ActionButton action="documentationEditor.italic" />
        <ActionButton action="documentationEditor.bold" />
        <ActionButton action="documentationEditor.link" />
        <ActionButton action="documentationEditor.code" />
        <ActionButton action="documentationEditor.image" />
      </div>
    </Teleport>
    <slot name="belowToolbar" />
    <CodeMirrorRoot
      ref="editorRoot"
      v-bind="$attrs"
      :class="{ editing }"
      v-on="focusHandlers"
      @keydown.enter.stop
    >
      <VueHostRender :host="vueHost" />
    </CodeMirrorRoot>
  </div>
</template>

<style scoped>
.MarkdownEditorRoot {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  gap: 8px;
  isolation: isolate;
}

.toolbar {
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  flex-direction: row;
  gap: 8px;
}

/*noinspection CssUnusedSymbol*/
.CodeMirrorRoot {
  /* Below popovers from the `belowToolbar` slot. */
  z-index: -1;
  min-height: 0;

  /*noinspection CssUnusedSymbol*/
  & :deep(.cm-content) {
    /*noinspection CssUnresolvedCustomProperty,CssNoGenericFontName*/
    font-family: var(--font-sans);
  }

  /*noinspection CssUnusedSymbol*/
  & :deep(.cm-line) {
    padding-left: 0;
    padding-right: 0;
  }

  /* The selection is drawn above the text, translucent, so that it shows on code blocks' opaque
   * backgrounds too (CodeMirror draws it below the text by default). */
  & :deep(.cm-selectionLayer) {
    z-index: 1 !important;
    /* Above the text, it must let clicks and drags through to the text. */
    pointer-events: none;
  }
  & :deep(.cm-selectionBackground) {
    background: var(--docs-selection) !important;
  }
  /* The caret inverts what is under it: dark on text, light on a code block. */
  & :deep(.cm-cursorLayer) {
    mix-blend-mode: difference;
  }
  & :deep(.cm-cursor) {
    border-left-color: #fff;
  }

  /*noinspection CssUnusedSymbol*/
  & :deep(.cm-editor) {
    flex-grow: 1;

    opacity: 1;
    color: var(--docs-text);
    font-size: var(--docs-font-size);
    line-height: var(--docs-line-height);
  }
}
</style>

<!--suppress CssUnusedSymbol -->
<style module>
/* === Syntax styles === */
/* The docs site's look, from the `--docs-*` tokens in `assets/base.css`. */

.heading1,
.heading2,
.heading3,
.heading4,
.heading5,
.heading6 {
  font-weight: 700;
  line-height: 1.25;
}

.heading1 {
  font-size: var(--docs-h1-size);
}

.heading2 {
  font-size: var(--docs-h2-size);
}

.heading3 {
  font-size: var(--docs-h3-size);
}

.heading4,
.heading5,
.heading6 {
  font-size: var(--docs-h4-size);
}

/* Heading lines (`decoration/blocks.ts`) are spaced as blocks. Padding, not margin: CodeMirror
 * measures its lines' boxes. */
:global(.cm-line.cm-heading) {
  padding-top: var(--docs-heading-space-above);
  padding-bottom: var(--docs-heading-space-below);
}
:global(.cm-line.cm-heading:first-child) {
  padding-top: 0;
}
:global(.cm-line.cm-heading3),
:global(.cm-line.cm-heading4),
:global(.cm-line.cm-heading5),
:global(.cm-line.cm-heading6) {
  padding-top: calc(var(--docs-heading-space-above) * 0.75);
}

/* Code blocks: one dark box over the fence lines and the code. The fence lines keep one code line's
 * height whether their markup shows (the cursor in the block) or not, so the text below never jumps;
 * shown empty, they are the box's top and bottom padding. The space outside the box is a transparent
 * border, not a margin: CodeMirror measures its lines' border boxes. */
:global(.cm-line.cm-codeBlock) {
  --code-block-gap: 0.5em;
  background-color: var(--docs-code-block-bg);
  background-clip: padding-box;
  color: var(--docs-code-block-text);
  padding: 0 var(--docs-code-block-padding) !important;
  font-family: var(--font-mono);
  font-size: var(--docs-code-font-size);
  font-weight: 400;
  line-height: 1.45;
}
:global(.cm-line.cm-codeBlock-first),
:global(.cm-line.cm-codeBlock-last) {
  /* Lines are border boxes. */
  min-height: calc(1.45em + var(--code-block-gap));
}
:global(.cm-line.cm-codeBlock-first) {
  border-top: var(--code-block-gap) solid transparent;
  /* The inner corner, inside the transparent border, keeps the token's radius. */
  border-top-left-radius: var(--docs-code-radius)
    calc(var(--docs-code-radius) + var(--code-block-gap));
  border-top-right-radius: var(--docs-code-radius)
    calc(var(--docs-code-radius) + var(--code-block-gap));
}
:global(.cm-line.cm-codeBlock-last) {
  border-bottom: var(--code-block-gap) solid transparent;
  border-bottom-left-radius: var(--docs-code-radius)
    calc(var(--docs-code-radius) + var(--code-block-gap));
  border-bottom-right-radius: var(--docs-code-radius)
    calc(var(--docs-code-radius) + var(--code-block-gap));
}
/* The page-wide dark mode inverts everything (#105); the site keeps code blocks dark in both modes. */
:global(.theme-dark .cm-line.cm-codeBlock) {
  filter: invert(90%) hue-rotate(180deg) brightness(1.2);
}

:global(.cm-line.cm-codeBlock-first) {
  position: relative;
  /* Dark mode filters each line, and the lines below would otherwise paint over the Copy button. */
  z-index: 1;
}
:global(.cm-exampleCopy) {
  position: absolute;
  top: 4px;
  right: 6px;
  padding: 1px 8px;
  border: 1px solid rgb(255 255 255 / 0.2);
  border-radius: 4px;
  background: rgb(255 255 255 / 0.1);
  color: #fff;
  font: 11px var(--font-sans, system-ui);
  cursor: pointer;
}
:global(.cm-exampleCopy:hover) {
  background: rgb(255 255 255 / 0.2);
}
/* What an example returns: a box of output, apart from the dark box of code. */
:global(.cm-line.cm-exampleReturns) {
  color: var(--docs-blockquote-text);
}
:global(.cm-line.cm-exampleResult) {
  background-color: var(--docs-code-bg);
  border-left: 3px solid var(--docs-result-border);
  padding: 0 var(--docs-code-block-padding) !important;
  font-family: var(--font-mono);
  font-size: var(--docs-code-font-size);
  line-height: 1.45;
}
:global(.cm-line.cm-exampleResult-first) {
  padding-top: 4px !important;
  border-top-right-radius: var(--docs-code-radius);
}
:global(.cm-line.cm-exampleResult-last) {
  padding-bottom: 4px !important;
  border-bottom-right-radius: var(--docs-code-radius);
}

/* A table's own width must not widen the editor: it scrolls inside its share of the width. */
:global(.cm-table-editor) {
  contain: inline-size;
}

:global(.cm-line.cm-blockquote) {
  border-left: 0.25em solid var(--docs-blockquote-border);
  padding-left: 1em !important;
  color: var(--docs-blockquote-text);
}

.processingInstruction {
  opacity: 20%;
}

.emphasis:not(.processingInstruction) {
  font-style: italic;
}

.strong:not(.processingInstruction) {
  font-weight: bold;
}

.strikethrough:not(.processingInstruction) {
  text-decoration: line-through;
}

.monospace {
  /*noinspection CssNoGenericFontName*/
  font-family: var(--font-mono);
  font-variant-ligatures: var(--font-mono-readonly-variant-ligatures);
  font-feature-settings: var(--font-mono-readonly-feature-settings);
}

/* Inline code, outside code blocks and results. */
:global(.cm-line:not(.cm-codeBlock, .cm-exampleResult)) .monospace {
  font-size: var(--docs-code-font-size);
  font-weight: 400;
  background-color: var(--docs-code-bg);
  border: 1px solid var(--docs-code-border);
  border-radius: var(--docs-code-radius);
  padding: 0.1em 0.2em;
}

.url {
  color: var(--docs-link);
}

/* === View-mode === */

:global(.CodeMirrorRoot:not(.editing) .cm-line),
:global(.CodeMirrorRoot .cm-line:not(.cm-has-cursor)) {
  :global(.cm-image-markup) {
    display: none;
  }

  .processingInstruction {
    display: none;
  }

  .link:not(a *) {
    display: none;
  }

  /* Underlined, as on the site, so colour is not a link's only mark. */
  a {
    cursor: pointer;
    color: var(--docs-link);
    text-decoration: underline;
  }

  .list:not(*) {
    /* Hide indentation spaces */
    display: none;
  }

  :global(.cm-BulletList-item),
  :global(.cm-OrderedList-item) {
    display: list-item;
  }

  :global(.cm-BulletList-item) {
    list-style-type: disc;
    &:global(.cm-BulletList-item-odd) {
      list-style-type: circle;
    }
    list-style-position: outside;
    text-indent: -0.4em;
    /*noinspection CssUnresolvedCustomProperty*/
    margin-left: calc(var(--cm-list-depth) * 0.57em + 1.1em);
  }

  :global(.cm-OrderedList-item) {
    list-style-type: decimal;
    list-style-position: inside;
    /*noinspection CssUnresolvedCustomProperty*/
    margin-left: calc(var(--cm-list-depth) * 0.85em);
  }
}
</style>
