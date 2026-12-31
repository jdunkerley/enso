# src/components/

Shared Vue UI: the app shell (`AppContainer/`, `CommandPalette.vue`, …) and the
**UI primitives** the dashboard was ported onto (#75). Import via
`$/components/…`. Nothing here may import `#/` (the dashboard; ESLint enforces
it).

## The primitives

One folder per primitive, holding its SFCs, its `variants.ts` and its
`__tests__/`:

| Folder              | Components                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `Button/`           | `Button`, `ButtonGroup`, `CloseButton`, `CopyButton`                                       |
| `Text/`             | `Text`, `Heading`, `TextGroup`                                                             |
| `Icon/`             | `Icon` (from `icons.svg`)                                                                  |
| `Dialog/`           | `Dialog`, `Popover`, `DialogClose`                                                         |
| `AlertDialog/`      | `AlertDialog`, `ConfirmDeleteModal` (asked through the modal stack)                        |
| `Menu/`             | `DropdownMenu`, `ContextMenu`, `MenuItem`, `MenuSection`, `MenuSeparator`, `MenuSubmenu`   |
| `Tooltip/`          | `Tooltip` (accessible), `VisualTooltip` (visual only)                                      |
| `ErrorBoundary/`    | `ErrorBoundary` (`onlyRenderErrors` at route and tab roots), `SuspenseLoader`              |
| `Spinner/`          | `Spinner`, `StatelessSpinner`, `Loader`                                                    |
| `Toast/`            | `ToastHost` (one, in `App.vue`), `ToastItem`; the store is `$/providers/toasts`            |
| `ModalHost/`        | `ModalHost`, rendering the modal stack `$/providers/modals`                                |
| `AboutModal/`       | `AboutModal` (one, in `App.vue`), opened by `openAboutModal()`                             |
| `KeyboardShortcut/` | `KeyboardShortcut` (a shortcut string drawn as modifier icons and keys)                    |
| `MenuEntry/`        | `MenuEntry` (a button entry of a popover menu: the user and info menus, the drive's menus) |
| `ProfilePicture/`   | `ProfilePicture` (a user's or organization's picture, or the default user icon)            |
| `InfoBar/`          | `InfoBar`, `InfoMenu`: the logo and info menu of the pages outside the dashboard (#83)     |
| `Link/`             | `Link` (a coloured link with an icon); `useClientNavigation` (`clientNavigation.ts`)       |
| others              | `Alert`, `Badge`, `Breadcrumbs`, `ProgressBar`, `Result`, `Scroller`, `Separator`          |

Also, from the settings page's port (#86): `CopyBlock/` (text that copies
itself; the copy toast is `Button/copy.ts`'s `useCopy`, shared with
`CopyButton`), `KeyboardShortcut/`, `ProfilePicture/` and `QrCode/` (drawn on a
canvas, with `uqr`'s port of Nayuki's encoder).

From the drive's modals (#92): `Drive/` holds `AssetIcon`, `AssetSummary`,
`DragModal` (the preview following a drag of assets) and `DuplicateAssetsModal`
(the duplicate-name dialog), opened with `resolveDuplications`
(`duplicateAssets.ts`). They are shared code, not `src/dashboard/`, so that
callers outside the dashboard (#192's drive mutations) can open them; the
directory listings they read come from `$/utils/driveQueries`, whose query keys
every caller shares. From #192, `Drive/` also holds `CopyInsteadModal` (the
"copy instead?" question when assets cannot be moved or restored between
categories), asked with `askToCopyInstead` (`copyInstead.ts`).

From the drive's table (#91): `EditableSpan/` (a text that becomes a one-field
rename form: Enter submits, Escape or a press outside cancels),
`SelectionBrush/` (the table's rubber-band selection, in page coordinates; not
the graph editor's brush) and, on `Breadcrumbs/`, the drive bar's needs
(`isLoading`, `onPress`, `onDragDelay`, and a focusable `role="link"` container
that Enter presses). `$/composables/dragDelay` (an action after a drag hovers
for two seconds) and `$/composables/focusRing` came with them.

From the drive's labels popover (#198): `Popover` can be positioned against an
element it does not render (`anchor`), returns focus to its opener when it has
no trigger (`opener`, or the element focused as it opened), and emits `closed`
after its exit animation, so it can sit on the modal stack. `Tooltip` opens on
focus only when the keyboard put the focus there (`$/utils/inputModality`).

From the engine log's Sources popover: `Popover`'s `keepFocus` (read as it
opens) leaves focus where it is, for a popover that a field opens as it takes
focus; `keepOutsideFocus` (read as it closes) leaves focus that is outside the
popover where it is, however it was opened.

From #207: a press on the backdrop of a `Dialog` or `AlertDialog` keeps focus
inside it (`keepFocusOnBackdropPress`), and Escape in a `ComboBox` whose list is
still fading out closes the dialog or popover around it, as it does once the
list has gone.

`ColumnResizeHandle/` is a table column's resize handle: a focusable `separator`
on the heading cell's right edge, dragged (the pointer is captured, text
selection is off and the drag's click stays in the handle), stepped with the
arrow keys (10px, 50px with Shift) and reset with Enter, Home or a double click.
It ignores keys with Ctrl, Alt or Meta held. It only reports widths (`resize` on
each move or key, `resizeEnd` when a drag or key is done, `reset`); the table
owns them. A press on it still reaches the document, so open popovers and menus
close. The drive's table uses it.

Forms and inputs are #79's.

**Toasts and programmatic modals are global stores**, not components you mount:
call `useToast()` (`@/util/toast`) or `useToasts()`, and
`useModals().open(C, props)`, or `useModals().ask(C, props)` for a confirmation
(it resolves `'confirm'` or `'dismiss'`). An `AlertDialog` opens with the focus
on its confirm button; **a confirmation that loses data for good sets
`losesData`** (`ConfirmDeleteModal` passes it on), which opens it on Cancel. A
stack modal leaves when it emits `close`; a `Dialog`/`AlertDialog` emits
`closed` after its exit animation, which is when to emit it. `ModalHost` is
mounted in `AppContainer.vue` and on the pages outside it (the authentication
pages, for example); never mount a second one on a page that has one. A dialog
opened by its own trigger stays a local `<Dialog>`.

`ProjectReconnect/FileChangedToast.vue` is the content of the toast
`reconnectProject` (`$/providers/openedProjects`) shows when a module's file
changed while its ydoc session was replaced (#604): Keep the file, or Restore my
version (Replace with my version, when edits made since are in the same places).
`ProjectReconnect/RestoredToast.vue` says how many changes were put back, with
Undo when the text was.

## Rules

- **Styles live in `variants.ts`.** Each primitive renders the `variants.ts`
  beside it. Its state variants (`selected:`, `pressed:`, `placement-*:`, …)
  match the `data-*` attributes the primitive sets; they are defined in
  `tailwind.config.ts` (`STATE_VARIANTS`), whose order decides which state wins.
  Motion uses `data-[…]:`/`aria-*:` (`*_MOTION` constants beside the variants).
- **Reka UI** (`reka-ui`, exact pin) provides the behaviour: focus, keyboard,
  dismissal, ARIA. Overlays teleport to `portalTarget()` (`#enso-portal-root`).
- **Prop names keep the dashboard's established spelling** (`isDisabled`,
  `isLoading`, `testId`, `tooltip`, variant names), with Vue mechanics: `class`,
  `*Class`, slots, `v-model:open`, a `trigger` slot instead of `X.Trigger`. See
  "Rulings from #78" in
  `docs/superpowers/specs/2026-09-30-react-to-vue-foundations.md`.
- **Links navigate in the app.** `Link` and a `Button` with an `href` turn a
  plain click on a link to a page of this app into a router push, through
  `useClientNavigation`. Use them (or that handler) for an in-app link, not a
  bare `<a>`, which reloads the page.
- **Boolean props need an explicit `undefined` default** when `false` means
  something different from "not set" (a variant default, a group's shared
  value): Vue casts an absent `boolean` or `string | false` prop to `false`.
- Component tests use `__tests__/mountWithProviders.ts` (portal root, attach to
  the document, auto-unmount) and `@testing-library/user-event`. Cover roles,
  keyboard, focus and Escape, not only what renders.

## Forms and inputs (#79)

The Vue form layer and inputs follow the same rules. The form is an in-house
`useForm` over zod (decision 2): see the header of `Form/Form.vue` for a usage
example, and "Rulings from #79" in the decision record for where it differs.

| Folder            | Components                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Form/`           | `Form`, `Field`, `FieldError`, `FieldValue`, `FormError`, `Submit`, `Reset`; `useForm`, `useField`, `useFormContext`; `errorMap.ts` (framework-free)        |
| `Inputs/`         | `Input`, `BasicInput`, `Password`, `HiddenFile`, `Dropdown`, `FormDropdown`, `Selector`, `MultiSelector`, `ComboBox`, `DatePicker`, `TimeField`, `OTPInput` |
| `Checkbox/`       | `Checkbox`, `CheckboxGroup`, `Check`                                                                                                                        |
| `Radio/`          | `Radio`, `RadioGroup`                                                                                                                                       |
| `Switch/`         | `Switch`                                                                                                                                                    |
| `Stepper/`        | `Stepper`, `Step`, `StepContent`, `useStepperState`                                                                                                         |
| `ContextualHelp/` | `ContextualHelp`                                                                                                                                            |

- **Inputs are form fields.** Each takes a `name` (and optionally a `form`) and
  binds to the enclosing `Form.vue` through `useField`; `Checkbox` and
  `Dropdown` also work without a form (`v-model`).
- **The control carries the ARIA state**: `aria-invalid`, and
  `aria-describedby`/`aria-errormessage` pointing at the field's error (the ids
  come from `useField`).
- **`help` is an explanation behind an (i)** (#1119), beside the label of
  `Field`, `Switch`, `Input`, `Password` and `ComboBox`; `description` stays in
  view. A button is labelable, so a field with `help` uses a `<label for>`
  beside the (i) instead of a `<label>` around the control. The text is also in
  a hidden element that `aria-describedby` names, shown when a search is after
  it (`Form/helpSearch.ts`). `ContextualHelp` opens on mouse hover, keyboard
  focus and press, stays open once pressed, and never takes the focus.
- **Native where it can be.** Checkboxes, radios, switches and the `Selector`
  are native inputs hidden in a `<label>`; lists, the combo box, dates and the
  one-time code are Reka.
- **State modifiers Reka's elements do not match** (`selected:`, `pressed:`,
  `outside-visible-range:`, `disabled:` on non-native elements) are respelled in
  `*_VUE_STATES` constants beside the variants, keyed on Reka's `data-*`/ARIA
  attributes (decision 5).
