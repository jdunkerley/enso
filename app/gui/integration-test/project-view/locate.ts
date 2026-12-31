import { expect, type Locator, type Page } from 'integration-test/base'
import assert from 'node:assert'

// ================
// === Locators ===
// ================

// === Button locators ===

function or(a: (page: Locator | Page) => Locator, b: (page: Locator | Page) => Locator) {
  return (page: Locator | Page) => a(page).or(b(page))
}

/** Show/hide visualization button */
export function toggleVisualizationButton(page: Locator | Page) {
  return page.getByLabel(/(Show|Hide|Show\/Hide) visualization.*/).first()
}

/** Visualization Selector button */
export function toggleVisualizationSelectorButton(page: Locator | Page) {
  return page.getByLabel('Visualization Selector')
}

// === Fullscreen ===

/** Enter fullscreen */
export function enterFullscreenButton(page: Locator | Page) {
  return page.getByLabel('Fullscreen')
}

/** Exit fullscreen */
export function exitFullscreenButton(page: Locator | Page) {
  return page.getByLabel('Exit Fullscreen')
}

export const toggleFullscreenButton = or(enterFullscreenButton, exitFullscreenButton)

// === Nodes ===

declare const nodeLocatorBrand: unique symbol

/** A locator which resolves to graph nodes only */
export type Node = Locator & { [nodeLocatorBrand]: never }

/** Filter selector that only matches input nodes. */
export const INPUT_NODE_FILTER = '.inputNode'
/** Filter selector that only matches output nodes. */
export const OUTPUT_NODE_FILTER = '.outputNode'

/** All nodes in graph */
export function graphNode(page: Page | Locator): Node {
  return page.locator('.GraphNode') as Node
}
/** Node with given binding (name) */
export function graphNodeByBinding(page: Locator | Page, binding: string): Node {
  return graphNode(page).filter({
    has: page.locator('.binding').getByText(binding, { exact: true }),
  }) as Node
}
/** Icon inside the node */
export function graphNodeIcon(node: Node) {
  return node.locator('.nodeCategoryIcon')
}
/** All selected nodes */
export function selectedNodes(page: Page | Locator): Node {
  return page.locator('.GraphNode.selected') as Node
}
/** All input nodes */
export function inputNode(page: Page | Locator): Node {
  return page.locator('.GraphNode.inputNode') as Node
}
/** All output nodes  */
export function outputNode(page: Page | Locator): Node {
  return page.locator('.GraphNode.outputNode') as Node
}

// === Function frames ===

/** The open function frames. */
export function functionFrame(page: Page | Locator) {
  return page.getByTestId('function-frame')
}
/** The nodes in the body of open function frames. */
export function frameBodyNodes(page: Page | Locator): Node {
  return page.getByTestId('frame-body-node') as Node
}
/** The input chips (the lambda's parameters) of a frame. */
export function frameInputs(page: Page | Locator) {
  return page.getByTestId('frame-input')
}
/** The stepper that picks a frame's sampled call. */
export function frameStepper(page: Page | Locator) {
  return page.getByTestId('frame-stepper')
}
/** The `not run` label a frame shows instead of its stepper. */
export function frameNotRunLabel(page: Page | Locator) {
  return page.getByTestId('frame-not-run')
}
/** The `not found` label a frame shows instead of its stepper when the engine has no such lambda. */
export function frameNotFoundLabel(page: Page | Locator) {
  return page.getByTestId('frame-not-found')
}
/** The label a frame shows instead of its stepper when the engine does not sample calls. */
export function frameCallsNotReportedLabel(page: Page | Locator) {
  return page.getByTestId('frame-calls-not-reported')
}
/** The display-only `return` chip under a frame's body. */
export function frameReturn(page: Page | Locator) {
  return page.getByTestId('frame-return')
}
/** The chip counting the failed calls of a frame's body, beside its stepper. */
export function frameFailedChip(page: Page | Locator) {
  return page.getByTestId('frame-failed')
}
/** The arrow of a node's lambda argument, which opens and closes its frame. */
export function frameToggle(node: Locator) {
  return node.getByTestId('frame-toggle')
}
/** The summary a closed block lambda shows in its node. */
export function frameSummary(node: Locator) {
  return node.getByTestId('frame-summary')
}
/** The `+` of a node's empty function argument, which creates the function. */
export function frameCreateButton(node: Page | Locator) {
  return node.getByTestId('frame-create')
}
/** The edges into the `return` chips of the open frames, as drawn. */
export function frameReturnEdge(page: Page) {
  return page.getByTestId('frame-return-edge')
}
/** The names of the arguments a node shows, left to right. */
export function argumentNames(node: Locator) {
  return node.locator('.WidgetArgumentName > .name')
}
/** The parts of a node that are growing in or shrinking out (`SizeTransition`). */
export function transitioningParts(node: Locator) {
  return node.locator('[data-transitioning]')
}
/** A handle that resizes `container` (a frame, a visualization) by an edge, not by a corner. */
export function resizeHandle(container: Locator, side: 'left' | 'right' | 'bottom') {
  return container.getByTestId(`resize-handle-${side}`)
}

// === Argument rows ===

/** The arguments of a node, or of a call in it, that are drawn on a line each. */
export function argumentRows(node: Locator) {
  return node.getByTestId('argument-row')
}
/** The line of the argument named `name`, at any depth. */
export function argumentRow(node: Locator, name: string) {
  // The innermost line around the name: a nested call's lines are inside the line that holds it.
  return node
    .getByTestId('argument-row-name')
    .getByText(name, { exact: true })
    .locator('xpath=ancestor::*[@data-testid="argument-row"][1]')
}
/** The parameter's name on a line, with what stands beside it. */
export function argumentRowName(row: Locator) {
  return row.getByTestId('argument-row-name').first()
}
/** The argument's value on a line. */
export function argumentRowValue(row: Locator) {
  return row.getByTestId('argument-row-value').first()
}
/** The arrows that open and close argument rows: the node's own comes first when it is open. */
export function argumentRowsToggle(node: Locator) {
  return node.getByTestId('toggle-argument-rows')
}

/** Whether the element with the keyboard focus is inside one of `locator`'s elements. */
export function containsFocus(locator: Locator): Promise<boolean> {
  return locator.evaluateAll((elements) =>
    elements.some((element) => element.contains(element.ownerDocument.activeElement)),
  )
}

// === Data locators ===

function componentLocator(locatorStr: string) {
  return (page: Locator | Page) => page.locator(locatorStr)
}

function testIdLocator(testId: string) {
  return (page: Locator | Page) => page.getByTestId(testId)
}

export const graphEditor = componentLocator('.GraphEditor')
export const codeEditor = componentLocator('.CodeEditor')
export const anyVisualization = componentLocator('.GraphVisualization')
export const loadingVisualization = componentLocator('.LoadingVisualization')
export const componentMenu = componentLocator('.ComponentMenu')
export const componentMenuMoreEntries = testIdLocator('component-menu-more-entries')
export const addNewNodeButton = testIdLocator('add-component-button')
export const componentBrowser = componentLocator('.ComponentBrowser')
export const componentBrowserInput = testIdLocator('component-editor-content')
export const nodeOutputPort = componentLocator('.outputPortHoverArea')
export const nodeComment = componentLocator('.GraphNodeComment')
export const nodeCommentContent = testIdLocator('graph-node-comment-content')

/**
 * A not-selected variant of Component Browser Entry.
 *
 * It may be covered by selected one due to way we display them.
 */
export function componentBrowserEntry(page: Locator | Page) {
  return page.locator(`.ComponentEntry`)
}

/** A selected variant of Component Browser Entry */
export function componentBrowserSelectedEntry(page: Locator | Page) {
  return page.locator(`.ComponentEntry.selected`)
}

/** A not-selected variant of Component Browser entry with given label */
export function componentBrowserEntryByLabel(page: Locator | Page, label: string) {
  return componentBrowserEntry(page).filter({ has: page.getByText(label) })
}

/** Right-docked panel */
export function rightDock(page: Page) {
  return page.getByTestId('right-panel')
}

/** Bottom-docked panel */
export function bottomDock(page: Page) {
  return page.getByTestId('bottomDock')
}

/** Button to add an item to a vector */
export function addItemButton(page: Locator | Page) {
  return page.getByRole('button', { name: 'new item' })
}

/** Button to delete a specific item from a vector */
export function deleteItemButton(page: Locator | Page) {
  return page.getByRole('button', { name: 'Remove item' })
}

export const navBreadcrumb = componentLocator('.NavBreadcrumb')

function visualizationLocator(visSelector: string) {
  // Playwright pierces shadow roots, but not within a single XPath.
  // Locate the visualization content, then locate the descendant.
  const visLocator = componentLocator(visSelector)
  return (page: Locator | Page) => {
    const hostLocator = page.locator('.VisualizationHostContainer')
    return visLocator(hostLocator)
  }
}

export const jsonVisualization = visualizationLocator('.JSONVisualization')
export const tableVisualization = visualizationLocator('.TableVisualization')
export const scatterplotVisualization = visualizationLocator('.ScatterplotVisualization')
export const warningsVisualization = visualizationLocator('.WarningsVisualization')

/** The plot area of a scatter plot, and its selection rectangle: d3 draws both, with no roles. */
export const scatterplotArea = (page: Page) => scatterplotVisualization(page).locator('.background')
export const scatterplotSelection = (page: Page) =>
  scatterplotVisualization(page).locator('.selection')

/** Type label on the visualisation */
export function visualisationNodeType(page: Page) {
  return page.getByTestId('visualisationNodeType')
}

// === Edge locators ===

/** All edges going from a node with given binding that are connected to another node. */
export async function connectedEdgesFromNodeWithBinding(page: Page, binding: string) {
  return edgesFromNode(page, graphNodeByBinding(page, binding).first())
}

/** All edges going from a node. */
export async function edgesFromNode(page: Page, node: Locator) {
  const nodeId = await node.getAttribute('data-node-id')
  return page.locator(`[data-source-node-id="${nodeId}"]`)
}

/** All edges going to a node with given binding. */
export async function edgesToNodeWithBinding(page: Page, binding: string) {
  return edgesToNode(page, graphNodeByBinding(page, binding).first())
}

/** All edges going to a node. */
export async function edgesToNode(page: Page, node: Locator) {
  const nodeId = await node.getAttribute('data-node-id')
  return page.locator(`[data-target-node-id="${nodeId}"]`)
}

// === Output ports ===

/**
 * Returns a location that can be clicked to activate an output port.
 * Using a `Locator` would be better, but `position` option of `click` doesn't work.
 */
export async function outputPortCoordinates(page: Page, node: Locator) {
  const nodeId = await node.getAttribute('data-node-id')
  const outputPort = page.locator(
    `.GraphNodeOutputPorts[data-output-ports-node-id="${nodeId}"] .outputPortHoverArea`,
  )
  await outputPort.elementHandle().then((element) => element?.waitForElementState('stable'))
  const outputPortArea = await outputPort.boundingBox()
  await expect(outputPortArea).toBeTruthy()
  assert(outputPortArea)
  const centerX = outputPortArea.x + outputPortArea.width / 2
  const bottom = outputPortArea.y + outputPortArea.height
  return { x: centerX, y: bottom - 2.0 }
}

/** Returns a locator for the create node from port button. */
export async function createNodeFromPortButton(page: Page, node: Locator) {
  const nodeId = await node.getAttribute('data-node-id')
  const button = page.locator(
    `.GraphNodeOutputPorts[data-output-ports-node-id="${nodeId}"] .CreateNodeFromPortButton:not([data-transitioning])`,
  )
  // Ensure the animation is complete.
  await button.elementHandle().then((el) => el!.waitForElementState('stable'))
  return button
}
