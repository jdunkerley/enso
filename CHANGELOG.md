# Next Release

#### Enso IDE

- [The examples in a component's help say what they return, shown apart from the
  code, and are copied without it.][1312]
- [A component that something open moves aside keeps the place you gave it, and
  goes back there when that is closed, in whatever order things were opened,
  moved and closed. Undo and redo around function frames, visualizations and
  arguments in rows go exactly one step at a time. The first time you change the
  layout of a function saved by an older version, the places of all its
  components are saved in the new way, in one step: expect one larger change of
  the project's file.][1147]
- [A list longer than 1,000 items can be scrolled to its end and sorted as a
  whole in the table visualization. Before, it showed only the rows up to a
  limit, and sorted only those.][1126] [The same goes for dictionaries, sets and
  JSON objects, and a large sorted table scrolls without being sorted again for
  each page.][1202]
- [Settings are shorter to read: each setting's explanation is now behind an (i)
  beside its name, which opens on hover, keyboard focus or click. Warnings and
  costs stay in view, searching Settings also finds the words of an explanation
  and shows it, and the Mapbox explanation is no longer drawn inside the empty
  token field.][1157]
- [Open a node's arguments into rows: the arrow after a selected node's
  arguments, "Arguments in rows" in its menu, or `Ctrl+Alt+E` shows them one to
  a line, and a call inside them can be opened the same way. Connections go in
  from the left, each to its own row.][1064]
- [Examples in the help panel that need an import can be copied too. Pasting one
  into the graph adds the imports the project does not have yet, and one undo
  takes back both.][1287]
- [An argument that takes a function and is not shown until it is set, such as
  `on` and `by` of `Vector.sort`, can have its function created too: a
  component's `+` menu of further arguments has "Create function for on", which
  writes the function and opens it as a frame.][1145]
- [A tall component, such as a table being typed in or a text of several lines,
  no longer hides what is below it: a component under it is shown just below,
  also in a project you only open. Where you put it is not changed.][1291]
- [Typing a comment no longer runs the program again: neither the comment of a
  component nor the documentation of a function. A program that is running goes
  on.][1130]
- [In an open function frame, adding a component no longer changes what the
  function returns: the result stays what it was until you change it. Each input
  of the function has its own `+` underneath it, for adding a component that
  uses it, and the inputs' connections are drawn as smooth curves. The
  component's visualization stays attached to the bottom of the open frame, as
  wide as the frame, rather than hanging separately below it.][1012]
- [Choosing another option in a dropdown keeps the arguments the new option also
  has. Changing `filter`'s condition from `..Equal` to `..Not_Equal` keeps the
  value, or the connection, you gave it.][1222]
- [Choosing another condition or text operation in a dropdown keeps what you
  compare with, also where it has another name: `..Equal` to `..Less`,
  `..Starts_With` or `..Contains` keeps the value or the connection.][1304]
- [A type name that does not fit in a visualization's toolbar is no longer cut
  short: it is hidden, and shown when the pointer is over its place.][1225]
- [The column chosen for the X axis of a scatter plot, and the Y axis label, are
  saved with the project and are there when it is opened again.][1305]
- ["Write All" and a component's "Write" now write what the graph shows, also
  when pressed right after a change. Before, they could write the result from
  before the change. If the last changes cannot reach the engine, nothing is
  written, and a message says so.][1258]
- [An empty argument that takes a function, such as the `function` of
  `prices.map`, shows a `+`. Pressing it writes a function that passes its first
  parameter through (`item-> item`) and opens it as a frame, ready for
  components to be added. One undo removes both.][1006]
- [Long lists are easier to read and edit: on one line a list shows its first
  three items and how many more there are, and its arrow opens all of them below
  it, one to a line, to drag, change, remove and add. Drag the right edge of the
  node to make it wider, and the line shows as many items as fit. In a node
  whose arguments are in rows, a list opens the same way inside the node, with
  up to 16 items, and each item takes a connection of its own. The count of the
  items that are not shown, such as `… +9`, opens them.][1171]
- [A function's output node can be deleted, after which the function returns
  `Nothing`. Inside a function (not `main`), a component's menu has **Use as
  output** to make its value the function's result.][1243]
- [Components can be added inside an open function frame with the component
  browser, by the same gestures as on the graph: the `+` under a component,
  Enter, or an edge dragged from a component or a parameter to empty space in
  the frame. A function written on one line gets a block of lines when it needs
  a second one. A value of the function dropped on the frame's `return` becomes
  what the function returns, and the component that was returned stays as an
  unused step. Paste writes into the frame the pointer is in, or the one whose
  components are selected.][1005]
- [The components inside an open function frame can be selected, moved, edited,
  recoloured, commented, deleted and copied like any other component. A moved
  component keeps its place in the frame, and the frame grows to hold it.
  Connections can be made between the components of a frame, from its
  parameters, and from components outside it; a value from inside a frame cannot
  be connected to a component outside it.][997]
- [The Geo Map works with no account and no access token: its background map is
  OpenFreeMap, and your data is never sent anywhere. Without a network your data
  still shows, over the outlines of the countries. The Mapbox token setting is
  gone.][1313]
- [A function written in place as an argument, such as the `item-> ...` of
  `prices.map`, can be opened below its component as a frame of components: its
  parameters are inputs, each line of its body is a component, and values from
  outside connect straight in. A stepper picks which call of the function the
  components show values for. Closed, a function of several lines shows its
  parameters and its number of steps (`item -> 2 steps`), and a one-line
  function stays as code.][977]
- [The slider of a number argument with a minimum and a maximum, such as the
  month of `Date.new`, shows its filled part clearly, also on a selected
  node.][967]
- [Components made from a visualization, such as the filters of a selection in a
  scatter plot or what a table has filtered, sorted and hidden, are now one
  component for each step, connected one after another.][1306]
- [An argument that takes a value or a list of them, such as
  `Text | Vector Text`, offers the list as a kind of its own. Switching from a
  text to the list wraps the text in a list, and switching back keeps a single
  text.][960]
- [Argument dropdowns can be used from the keyboard: the arrow keys move through
  the entries, also while typing to filter them, and Enter chooses one.][953]
- [The list of kinds a union argument offers shows every kind without scrolling,
  the kind icons sit on the text's baseline, the whole-number icon is redrawn to
  read at small sizes, and a `regex '…'` value is outlined as one value
  again.][950]
- [A component with more than one warning now shows how many beside its warning
  icon, up to `100+`. Click the number to see them all in the Warnings
  visualization; one undo gives back the visualization you had.][1217]
- [A component placed from the component browser shows its arguments' widgets
  (pickers, dropdowns) as soon as it appears, instead of showing the bare
  argument names for a moment first.][952]
- [Column dropdowns show each column's type beside its name.][949]
- [Table expressions suggest the values an argument takes: typing
  `cast([Value], ..` lists the value types to cast to.][941]
- [Widgets that depend on other arguments (join conditions, filter values,
  column formats) update only when those arguments change, show a loading marker
  when slow, and fall back to the type's own widget when an input has an error.
  Database table-name pickers search the database as you type.][933]
- [Arguments that accept several types of value, such as a number or `Nothing`,
  show a small icon for the kind of value; on a selected node it opens a list of
  the kinds, and choosing one writes a value of that kind. Regular-expression
  arguments get their own input.][917]
- [Paste many values into a list at once: "Paste" below its items, or `Ctrl+V`
  while the list has the focus, adds each line, cell or comma-separated value of
  the clipboard as an item. Items that are added and have no room in the node
  are shown right away in the pop-up of the list.][1172]
- [Date, time and number pickers and other widgets now come from the argument's
  type in the standard library, so they also appear inside nested calls and for
  optional arguments such as `Integer | Nothing`.][912]
- [Arguments a component always shows appear on its node at once, and a library
  can show an argument only while its node is selected][896]
- [A plug icon in the left rail, above Settings, shows whether AI agents (MCP)
  are off, have a problem, are on, connected or working. Click it to see the
  connected app and its last five calls, or to turn MCP on.][878]
- [Operator expressions read as code on one line: a run of the same kind of
  operator (`a + b + c`) is one flat row, a part that binds differently
  (`2 * 3 + 4`) is shaded, and parameter names no longer appear between
  operands. Nodes stay one line high however deeply their calls nest.][895]
- [Widgets show why they could not load, instead of disappearing: a warning
  marker on the argument gives the reason, the argument stays editable, and the
  Logs panel has the details. New projects no longer import
  `Standard.Visualization`.][891]
- [Selecting a node no longer expands it to show every hidden argument: a
  round ＋ after a call's arguments, shown while the node is selected, adds any
  of that call's other arguments, and a call inside another call's argument is
  outlined with its own ＋. Every argument now shows its name, even when its
  value is given by position][850]
- [In a narrow visualization, the toolbar buttons and pickers that do not fit
  are in a menu at its end, rather than cut off.][1244]
- [The JSON and tree view can be used from the keyboard: Tab enters it, the
  arrow keys move between entries and open or close branches, Enter adds a
  component for the entry (Shift+Enter for every entry beside it), and the
  context-menu key or Shift+F10 opens the entry's menu, which the arrow keys and
  Escape drive too.][822]
- [The scatter plot of a table has an "X Axis" picker in its toolbar, to choose
  which column of numbers, dates or times it plots along the bottom.][1224]
- [The SQL Query view colours keywords, strings, numbers and comments.][840]
- [The Component Browser's AI prompt and AI nodes are removed, with the local
  `claude` agent behind them. AI agents work with the IDE through its MCP server
  (Settings → AI). A project that has an AI node still opens: the node is an
  ordinary component, and its prompt an ordinary comment.][841]
- [Agents connected over MCP can undo and redo their own edits, save a version,
  list every error and warning of a function in one call, and refresh the
  values. They never turn Write on: undo and refresh are refused while the
  project's code turns output on.][844]
- [A date-and-time picker for Date_Time values: Date_Time.now, a calendar beside
  a time you can type or pick from hour, minute and second columns, then Set.
  Date pickers also get Cancel and Set. Editing a value keeps its finer parts
  and time zone.][832]
- [Agents connected over MCP can arrange and move nodes, resize a visualization,
  and take a picture of the graph.][831]
- [A Boolean argument shows its value next to the checkbox, and a dropdown under
  it to choose True or False.][830]
- [Agents connected over MCP can switch between open projects, read and rewrite
  a workflow's or a function's documentation, and add images to it.][825]
- [Libraries can provide their own visualizations][817]: a `.vue` file in a
  library's `visualizations/` folder appears in the view picker once the library
  is imported, and `Standard.Image` now ships the Image view this way.
- [Agents connected over MCP can list the visualizations a node offers and look
  at any of them, as a picture or as its data.][809]
- [Drag an argument's value off a node to turn it into a node of its own,
  connected back by an edge. A … after a component's arguments adds any of the
  parameters it is not showing.][827]
- [Right-clicking a table cell offers the components that the value's library
  describes for it (its row, column or value, or the table or sheet it links
  to), and right-clicking an entry of the JSON tree adds a component for it or
  for every entry beside it.][795]
- [Agents connected over MCP can create and open projects and add, edit, remove
  and group nodes; each run of changes is one undo step. Settings → AI can also
  set up Claude Desktop.][790]
- [A date argument has a dropdown arrow under it that opens a menu of
  `Date.today`, `Date.yesterday`, `Date.tomorrow` and a calendar; the argument
  shows the code it holds, and a `Date.new` shows its year, month and day as
  fields. Items of a list of dates get the arrow too. A time-of-day argument
  likewise has a menu of `Time_Of_Day.now` and a time field you can type
  into.][789]
- [External agent apps (Claude Code, Codex, GitHub Copilot) can connect to the
  IDE over MCP and read the open project. Turn it on in Settings → AI.][782]
- [The pop-up of a long list scrolls through the whole list, without a button
  for the next 200 items, and a list of thousands of items opens quickly. The
  arrow keys, Page Up and Page Down go through it too.][1328] [A collapsed
  component with a long text can be made wider by dragging its right edge, and
  shows more of the text; drag it back for the width it had.][1328]
- [The help panel shows each argument's type, default, widget and description in
  a tooltip on the component's node, and can expand the node to list them.
  Examples have a Copy button that pastes them into the graph as
  components.][788]
- [The JSON visualization is a tree that loads each branch when you open it, a
  page at a time, with no limit on size or depth. It explores any value, and
  double-clicking an entry adds a component for it.][771]
- [A database table whose rows cannot be read shows the database's error in the
  table visualization instead of an empty table.][776]
- [A component whose value is an image opens in the Image visualization.][758]
- [Charts are offered for every value whose library can draw them, not a fixed
  list of types.][751]
- [Showing or resizing a visualization moves the components in its way, and
  hiding it puts them back where they were. The moves are part of the same undo
  step.][735]
- [Projects now run on the JVM engine by default, which starts library code such
  as Image, Postgres and AWS faster. (The native engine this replaced has since
  been removed.)][666]
- [On Windows the installer prepares the engine for faster project opens, so the
  first projects open quickly from the first launch; installing takes about a
  minute longer. Opening a project no longer interrupts that preparation where
  the IDE does it itself.][671]
- [With the JVM engine, a notice says when the IDE is preparing the engine for
  faster project opens, a one-time task of a few minutes on the first launch,
  and when the engine is ready.][662]
- [With the JVM engine, the IDE starts and warms up an engine in the background
  while you are on the dashboard, so the next project opens faster. Turn it off
  with Pre-start the engine in Settings → Local → Engine; it uses about 0.8 GB
  of memory while no project is open.][658]
- [When the connection to a project restarts, edits that had not been saved yet
  are put back, along with the selection, the open code panel and an open
  component browser. If the file changed in the meantime, it is kept and you are
  offered your version instead.][654]
- [A project whose libraries cannot be loaded now says which ones, in a message
  of its own. If the edition installed with the IDE has them, the message offers
  to switch the project to it: Switch and reopen saves a version of the project
  first (if you keep versions), changes its edition and opens it again. A
  project whose edition is not installed, and so runs on the installed one, gets
  the same offer.][655]
- [Inside a folder, the Drive's first row is a `..` entry that takes you up to
  the parent folder: double click it, or reach it with the arrow keys and press
  Enter. Drop files or folders on it to move them up a level.][642]
- [The Drive's columns can be resized: drag the right edge of a column's
  heading, or focus it and use the arrow keys. A double click puts the column
  back to its default width. The widths are remembered, and are the same in
  every folder and category.][629]
- [The sample projects now update with each new version of the IDE, unless you
  have edited them; opening a sample does not count as an edit. An edited sample
  with a newer version shows an "Update available" pill in the Drive: click it,
  or choose Update Sample in the sample's context menu, to update it, or press
  Update All in the Samples folder's toolbar to update every sample that has a
  newer version. If you keep versions of your projects, your edited sample is
  saved in its version history first; otherwise it is kept beside the new one as
  a dated copy.][622]
- [The "Include prerelease versions" setting now applies in every build: the
  new-version dialog of builds that cannot update themselves (development builds
  and unsigned macOS) offers release candidates too, and a repository with no
  stable release no longer reports a failed update check.][573]
- [Saving a version is easier: Ctrl/Cmd+S works from the code editor and the
  documentation panel too, a toast shows while it saves, and it says so when
  there is nothing to save. A comment given while a save is running is added to
  it, or, if that save has already committed, saved in a second version right
  after.][574]
- [A fresh installation opens a short Getting Started sample, which reads a
  file, filters it, totals it by month and charts the totals, with documentation
  that walks through it one step at a time.][617]
- [The sample projects a new installation copies to the Samples folder share
  their input files in one Samples/Data folder and write their results to their
  own output folder. Each opens with its nodes laid out and commented, and its
  documentation says which nodes to select to see the results.][607]
- [A user documentation site, with guides to the IDE and a reference of every
  standard library component, drawn as the graph editor shows it, at
  https://jdunkerley.github.io/enso/.][592]
- [The Help menu, the Enso menu and the other links to the original company's
  website and community are gone, as are the online documentation links for
  components (including the F1 shortcut). Local versioning commits use your own
  git identity, or `Enso IDE <ide@localhost>` when you have none. Settings and
  About become two buttons at the bottom of the left rail, replacing the menu in
  the top bar, and both rails now run the full height of the window.][566]
- [The component help panel looks like the user documentation site's pages
  (headings, the component's signature, inline code and dark code blocks), and
  links to the component's page there ("View on docs site"); F1 opens the panel
  on the selected component. A new Documentation button in the left rail (also
  in the command palette) opens the site's introduction.][626]
- [Projects open faster: the collaborative-editing server now runs beside the
  engine instead of inside it.][593]
- [The installer includes four sample projects (sales overview, orders and
  customers, a local SQLite database, text cleaning), copied to the Samples
  folder on first start. The IDE no longer downloads samples from the
  internet.][570]
- [The component browser no longer lists the components of
  Standard.Visualization, the library the IDE uses to prepare visualization
  data.][565]
- [Choosing a file format, or a file, in Data.read adds the import of the
  library that reads it.][552]
- [A settings cog replaces the account menu at the top right of the dashboard;
  it opens Settings and About. The Account settings page, the empty notification
  tray and the offline notice are gone, and Settings opens on the Local
  tab.][519]
- [Projects open faster: a new project shows its first table sooner.][514]
- [The macOS installer is signed and notarized, so macOS opens it without a
  warning, and the app updates itself.][913]
- [New projects import only Base, Table, Database, Examples and Visualization
  instead of a dozen libraries. Components of other libraries stay in the
  component browser, and using one adds its import.][482]
- [The component browser finds the components of every installed library as soon
  as a project opens, whether or not the project imports the library, and
  picking one adds the import. Where two components match a search equally,
  those of the libraries the project imports come first.][476]
- [The Windows installer is a standard installer: it can install silently (`/S`)
  and shows a single entry under installed apps.][255]
- [Enso updates itself: when a new version is out, it offers to download it and
  installs it on restart. Settings → Local can include prerelease
  versions.][256]
- [Secrets without Enso Cloud: create and manage encrypted secrets in Settings →
  Local → Secrets, and use them in workflows.][264]
- [New secret button in the Drive bar: create a secret without opening Settings,
  and copy its `secret://` path from the confirmation.][272]
- [Engine logs in the project view: a Logs tab next to the code editor follows
  the engine's log as it is written, flags errors, and scrolls back through
  earlier lines and sessions. Code and Logs buttons at the bottom left open the
  panel on either tab (a red dot marks new errors); `` Ctrl+` `` and `Ctrl+L`
  open the panel on Code or Logs, switch to it, or close the panel, and the
  panel's header has fullscreen and close buttons.][279]
- [The Logs tab shows your own log messages and the libraries' logs, with the
  engine's internal logs hidden: tickboxes next to the level filter choose
  Engine, Libraries and User log messages. The error badge counts errors in the
  log, not the engine's console output.][339]
- [SQL queries and performance timings in the Logs tab, when you want them:
  Settings → Local → Engine logs can log the SQL queries of database connections
  and how long each operation (each query among them) took, from the next time a
  project opens. The Logs tab then offers SQL queries and Performance tickboxes.
  SQL queries are no longer logged otherwise.][342]
- [Download the log file of the session the Logs tab shows, or reveal it in
  Explorer, Finder or your file manager, with the buttons at the right of its
  toolbar.][343]
- [One log viewer: Activity → Show Logs opens a session in the same viewer as
  the Logs tab, with its filters. Both can now page back through a whole session
  with Load older lines and reload an earlier session.][345]
- [The Logs tab's source tickboxes are in a Sources menu beside the text filter:
  its button names the sources shown, and it opens as you start typing in the
  filter. The Logger box is gone, and the Logs tab always shows the running
  session: earlier sessions open from Activity → Show Logs.][347]
- Table views no longer need an AG Grid Enterprise licence. The grid uses AG
  Grid Community and provides its own equivalents for the Enterprise features
  the IDE used — server-driven paging (via the Infinite Row Model),
  set/multi-value column filters, multi-cell range selection with
  copy/cut/paste, and the cell and column context menus — instead of running
  Enterprise code unlicensed behind a watermark.
- [The table grid has been updated to AG Grid 36 (from 32)][37]. Table views
  keep the same appearance and behaviour. Internally the IDE now uses AG Grid's
  own Vue component instead of a local copy of it.
- [The frontend toolchain has been brought up to date][39]: pnpm 12, Vue 3.5.43
  and ESLint 10. No user-visible behaviour changes; the build now fails loudly
  rather than silently skipping a dependency's install scripts, which had been
  quietly skipping the one that fetches the sourcemap-upload binary used by
  releases.
- The IDE now starts in a local-only mode when it has no Enso Cloud
  configuration: a non-JSON configuration response is treated as empty, Cognito
  authentication is disabled instead of initialized with blanks, and the app
  boots straight into the local drive — with a stand-in session and no "Enso
  Cloud is unavailable" dead-end — rather than a broken login screen.
- Fix AI prompt cancellation leaving the queue wedged. Cancelling an in-flight
  prompt could leave the next prompt failing with `stdin write failed`, and any
  subsequent prompt stuck on "waiting"; the cancel path now pre-swaps the
  child's readiness deferred so follow-up prompts synchronize on the respawned
  `claude` child instead of racing past a stale `ready` and writing into a dying
  stdin.
- AI mode in the Component Browser is now a first-class option, with a three-way
  mode switch (robot / search / code) accessible by clicking the icon next to
  the Component Browser input. A newly opened Component Browser reuses the mode
  you last picked; until you pick one it defaults to AI, and falls back to
  component search whenever the AI agent is not usable. AI counts as usable only
  once the local `claude` agent has actually started and answered its warm-up
  turn — a missing, broken, or unauthenticated CLI now leaves AI mode disabled,
  with the reason shown as a hint on the entry. Existing AI nodes can be edited
  by reopening the Component Browser on them — the prior prompt is sent back to
  the agent so the function definition is rewritten in place.
- [Components keep their colour and icon while a workflow is loading][71],
  instead of showing grey with the Enso logo until they are computed. Each
  component's last known colour and icon are saved with the workflow and shown,
  faded, until the component has been computed again.
- [The IDE no longer closes the open project and blanks its window after sitting
  idle][72] when running without Enso Cloud. Returning to the window, or the
  network reconnecting, used to re-check the Enso Cloud configuration, and while
  that check was under way the IDE briefly treated the local user as signed out.
- [Tidy up lays out the graph, or the selected components, as a clean
  top-to-bottom flow][74], with each chain of components in its own straight
  column and separate streams side by side. Use the button next to the Align
  menu when several components are selected, the graph's context menu, or
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>. A single undo reverts it.
- [Restoring an asset version now shows its own icon instead of the "history"
  circular-arrow icon][116]. `icons.svg` defined the `restore` and
  `graph_editor` symbols twice each; since `<use href="#id">` silently resolves
  to the first match, the second drawing of each was dead. The icon generator
  now fails with a clear error if a `<symbol>` id is ever duplicated again.
- [Fixed several font issues][117]. The SQL and GeoMap visualizations now render
  their monospace text in the actual bundled monospace font instead of silently
  falling back to the browser default; scatterplot and histogram axis labels are
  now measured with the font they actually render in, so long labels no longer
  sit off-centre; the IDE no longer fetches M PLUS 1 from Google Fonts at
  startup, relying solely on the bundled copy; and the bundled DejaVu Sans Mono
  and M PLUS 1 fonts now ship with their licence notices.
- [The Tidy up and spacing icons are easier to read][122]. Tidy up is now three
  solid blocks in columns, matching the weight of the align icons beside it, and
  the "no spacing" and "tight" spacing icons no longer blur into solid blocks on
  standard-resolution screens.
- [Icons look more consistent with each other][123]. Line icons now all have
  rounded ends and corners, two-tone icons use a single, lighter shade for their
  background shape, and a few odd line weights have been evened out. Nothing has
  been redrawn: every icon keeps its shape.
- [Several icons have been redrawn][124]. Copy and close each use one drawing
  everywhere; "information" is a solid circle with an i; the component browser's
  metadata category has its own icon instead of reusing "information"; and the
  documentation, find, join, union, root and workflow icons, which were drawn
  entirely in a faint shade, now have a solid shape.
- [Icons are a more even size][125]. Over eighty icons that filled their whole
  square, such as delete, folder and the zoom buttons, now leave the same small
  margin as the rest, so toolbars no longer have some icons looking bigger than
  their neighbours. Menus and breadcrumbs share one chevron, and the graph
  editor icon now shows a small graph.
- [Thin and faint icons have been redrawn][126]. Icons such as document,
  properties, schedule and the heading buttons now use the same line weight as
  the rest, help matches the information icon, and the component browser's
  category icons (convert, parse, random and others) are clearer at their small
  size.
- [Icons that meant the same thing now match everywhere][127]. The Trash
  category and label deletion use the standard trash icon, clearing the HTTP
  cache shows a trash can, zipping shows the join icon, time-of-day and
  dictionary functions share the time and array icons used elsewhere, and
  cloning a project version in the activity log shows the duplicate icon. In a
  workflow saved by an earlier version, a few components (those that parse text,
  for one) may show a default icon while the workflow loads, until they are
  computed again.
- [The dashboard's icons now match the rest of the IDE][128]. The project
  browser, settings, sign-in pages and menus draw their icons from the same set
  as the graph editor, so an action shows the same icon wherever it appears: the
  close, check and lock icons, the chevrons in menus and dropdowns, and the run
  and stop buttons on projects all match. The offline, notifications,
  two-factor, repeat and keyboard-key icons have been redrawn in the same style.
- [The project browser, settings and sign-in pages now use the same M PLUS 1
  typeface as the rest of the IDE][129], instead of three custom variants of it.
  Text looks almost the same, with slightly different spacing around dots,
  hyphens and commas, and the IDE download is about 1.3 MB smaller.
- [Code now uses the Monaspace Neon typeface][132]: the code editor,
  documentation code, table values and visualizations. It is designed for code,
  and its letters adjust their spacing to their neighbours so that narrow and
  wide characters such as `i` and `m` read more evenly. The code editor's text
  grows from 12 to 13 px to match the new typeface's size; node text is
  unchanged. A new "Code ligatures" setting, under Settings → Appearance and off
  by default, joins operators such as `->` and `>=` into single symbols in
  documentation code, tables and visualizations; the code editor always shows
  them as separate characters.
- [Comments in the code editor are handwritten][133]: they show in Monaspace
  Radon, a handwriting face with the same character widths as the code font, so
  code and comments still line up. The new "Handwritten comments" setting under
  Settings → Appearance turns it off.
- [Node text is now in Monaspace Neon][135], the same typeface as the code
  editor, as are the Component Browser's entries and AI placeholder nodes. Nodes
  are about 14% wider on average, so graphs laid out side by side may overlap
  after updating: use Tidy up (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>) to
  re-space them.
- [Node comments in the graph are handwritten too][187]: with the "Handwritten
  comments" setting on, the comments above components show in Monaspace Radon,
  like comments in the code editor, at the same size as before. Turning the
  setting off keeps the previous typeface.
- [Settings work when the IDE runs without Enso Cloud][186]. In local-only mode
  the Account tab used to fail with "Something went wrong"; it now shows you as
  an offline user, and explains that cloud account settings such as your
  password, two-factor authentication and organization are not available. The
  user menu shows the same offline user, and the cloud-only Usage tab is hidden.
- [Opening a project switches to it straight away][174], with a loading spinner
  in the graph area until the project is ready, just as when Enso reopens the
  project you had open last time. Before, the graph area stayed blank until the
  project had opened, with only the small spinner on the project's tab to show
  progress. If the project fails to open, the reason is shown in its place.
- [Graph editor shortcuts can be changed][188]. Settings → Keyboard shortcuts
  now lists the graph editor's actions beside the dashboard's, grouped by
  category, and a new shortcut works at once in an open project. A key that
  another action already uses in the same place is refused, with that action
  named. The command palette lists the graph editor's actions too, with your
  shortcuts. Shortcuts you changed before are kept.
- [Screen readers can use the drive's file list][219]. It is announced as a
  grid, with each row's position and whether it is selected, and Tab reaches it
  once: the arrow keys move within it, and Tab moves on. The row you reach with
  the keyboard is outlined. Dragging files and folders is announced too: what is
  being moved, and where it was dropped or that the move was cancelled. To move
  items with the keyboard alone, cut them and paste them into a folder.
- [Local projects you open are listed under Recent][227]. The drive's sidebar
  has a Recent category under Local, listing the local projects you opened most
  recently, newest first, with the folder each is in. Right-click one to open
  it, show it in your file browser, or remove it from the list. A project you
  move or rename in the IDE keeps its place.
- [Local projects can have labels][226], as cloud assets do. Right-click a
  project in the Local category and choose "Label…", or use the edit button in
  its Labels column, to add, create or remove labels; the search bar's label
  chips then show only the projects that carry any of the chosen labels. Labels
  are kept on this computer, and travel with a project when it is copied. Local
  folders and files cannot be labelled yet.
- [The Versions tab now works for local projects kept in git][234], including
  from the graph editor, where it shows the open project's versions: list a
  project's versions (following it across renames and moves), see what changed
  in each, compare any two, restore one (an open project is closed and reopened
  around it), duplicate one, and edit a version's comment.
- [Local projects can keep versions with git][235]. When git is installed, a
  version is saved when a project closes, and on demand with Ctrl/Cmd+S (or
  Ctrl/Cmd+Shift+S and the new save icon, to add a comment). A dot beside the
  project name, and a ● on its tab, show changes since the last version. The
  first time, the IDE offers to create a repository in the projects folder (or
  to use the one it is already in); Settings → Local has a new Versions section.
- [The IDE is local-only: no Enso Cloud sign-in or cloud drive][243]. It starts
  straight into the local drive, with no cloud categories, sign-in, or sign-out.
  Map visualizations now use your own Mapbox access token, which you set in
  Settings → Local → Maps.
- [Datalinks are now a local feature][246]. You can create and edit `.datalink`
  files in your own folders (the same files `Data.read` opens) from the drive's
  New Datalink button and context menu, and pick them in the graph editor's file
  widget.
- [The IDE adds the imports your code needs][466]: when a new or edited
  component, or a dropdown choice, uses a type from a library the project does
  not import, the import is added with it. Opening a project adds any imports
  its `Main.enso` is missing, and a notice says which.
- [Column pickers on wide tables are much faster][926]: the column list is sent
  once per node rather than once per dropdown, and database tables and
  recomputed tables reuse it. Column dropdowns now offer only columns of a kind
  the method accepts (`..Sum`, for example, offers number columns).

#### Enso Language & Runtime

- [A name that is both a module and its type now means one or the other][1231].
  After `from project.Mod import Mod`, `Mod` is the type: the module's other
  types and its submodules can no longer be reached through it (`Mod.Other`,
  `Mod.Mod`). That is now a compile error that names the import to add. Where
  the type is only known at run time, such a name is `No_Such_Method`, unless a
  library or project exports the type under its module's path. After
  `import project.Mod`, `Mod` is the module, as before. This can break code that
  relied on the old lookup, such as `Text.Case` where `Text` is the type.
- [A function's parameters can be named in a type][976]:
  `(function : (index : Integer) -> (item : Any) -> Any)`. The names only
  describe what the function is given: they change no check, and the IDE shows
  them in an argument's type. A method that returns a function, or a field whose
  type is a function type, now has that function type as its result type in the
  IDE's suggestions. `(name : Type)` in a function type's parameter position is
  now always such a name, even when a variable or method of that name exists. A
  name starting with an upper-case letter in that position, as in
  `(Integer : Text) -> Integer`, and a named result, as in
  `Integer -> (x : Integer)`, are compile errors, even where the name exists
  (they compiled before but meant nothing). The standard library's `map`,
  `filter`, `fold`, `each`, `sort`, `distinct` and similar methods on vectors,
  arrays, ranges, dictionaries and columns now name theirs (`item`, `index`,
  `accumulator`, `key`, `value`).
- [The native engine is gone][694]. The IDE and the `enso` command run on the
  bundled JVM, so libraries with Java code of their own work everywhere.
  `ENSO_ENGINE_MODE=native` and `jvm: false` in a project's `package.yaml` are
  still accepted but no longer do anything.
- [A list with an error in it, such as `[1, x, 3]` when `x` is an error, now
  shows the error on its component, with the index of the item:
  `Error at index 1: …`, as `map` does. Before, the list was made with the error
  inside, and nothing showed it until the item was used.][1256]
- [Removed the unused `T in Context` type-signature syntax][384]. Writing `in`
  in a type, as in `foo : Integer -> Integer in Input`, is now a compile error;
  the context part was never checked. Execution contexts are unaffected: they
  are controlled with `Runtime.Context`, not with types.
- [Fixed `==` sometimes answering `False` for equal values in the native
  engine][66]. When a comparison attached a warning - for example comparing a
  Float with an equal Decimal, which attaches `Loss_Of_Numeric_Precision` - the
  native (non-JVM) engine could report the two values as unequal, and keep doing
  so for the rest of the session. Anything built on `==`, such as `contains`,
  filters and dictionary lookups, could be affected. JVM mode was not affected.
- [Fixed an intermittent failure in the engine's standard library import test on
  Windows CI][65]: it now also waits for the project's code-completion data,
  which can arrive after execution has finished.
- [The third-party notices shipped with the standard libraries now describe
  exactly the libraries that ship][64]. Standard.DuckDB now credits DuckDB and
  the libraries built into its native code, Standard.Microsoft credits JNA, and
  Standard.Snowflake names the gRPC, Protocol Buffers and Commons Codec versions
  it actually bundles (it listed older ones) and credits gRPC xDS.
- [Extending `Boolean`, `Nothing`, `Text` via extension methods][14980]
- [Avoid exposing `Runtime.current_execution_environment` & co.][14989]
- [Engine toolchain: Scala 2.13.17 and the sbt plugin set][33]
- [The Google Analytics and Google Sheets libraries used by Standard.Google have
  been updated][62], together with the gRPC and Protocol Buffers libraries they
  use to talk to Google (gRPC 1.83, protobuf 4).
- [`run.cmd`, the Windows build-script entry point, works again][70]. It failed
  with "`)` was unexpected at this time" before running any command.
- [The Azure libraries used by Standard.Microsoft have been updated][61]
  (azure-identity 1.18.6, azure-storage-blob 12.35.1, azure-resourcemanager
  2.64.0), with their Netty and Reactor dependencies. The native TLS library
  bundled with Standard.Microsoft is now actually used: with the older Netty it
  failed to load (checked on Linux), so connections silently fell back to Java's
  built-in TLS.
- [Security updates for libraries shipped with the engine, the launcher and
  Standard.Base][60]: logback 1.6.4, JGit 7.8, Bouncy Castle 1.86, Jackson
  2.22.3, protobuf-java 4.36.2 and SnakeYAML 2.7. The previous versions had
  published vulnerabilities, including one in the log deserialization the engine
  uses to send its logs to a logging server. `Json.parse` error messages now
  report the position of the offending character, or the start of an
  unrecognized token, instead of the position just after it.
- [The Rust-to-WebAssembly bindings used for the parser have been updated
  (wasm-bindgen 0.2.128), and the build tooling's HTTP client with them (reqwest
  0.13.5)][57]. No behaviour changes: the parser behaves the same in the IDE,
  and downloads use the same TLS setup as before.
- [Rebuilding the engine no longer fails, or ships a corrupted archive, when
  Standard.Image is re-indexed][56]. The library's source archive used to pack
  the previous copy of itself.
- [Building the engine on Windows no longer fails from a deeply nested
  checkout][54]. Indexing the standard libraries passed so many file paths to
  Java that the command line exceeded Windows' length limit. A build that fails
  while indexing no longer leaves the next build skipping the indexes silently.
- [The developer documentation is no longer published from this repository][53].
  Its workflow could only publish to the upstream project's site, so every run
  failed.
- [Routine library updates for the engine][52]: circe, cats, ZIO 2.0.22,
  Typesafe Config, SLF4J, OpenCV 4.9 and around twenty smaller libraries, within
  their current release lines. No behaviour changes. Libraries whose newer
  releases change licence, JPMS module layout or API (Apache Commons, ICU, POI,
  JNA, the Azure and Google Analytics SDKs) are held, each with a note
  explaining why. The third-party notices shipped with the engine, launcher and
  standard libraries have been brought up to date, including the Scala 2.13.17
  notices.
- [The build tooling now uses the maintained GitHub API client][51]. It no
  longer depends on an unmaintained fork, which had been holding back the async
  runtime and HTTP libraries; those have been updated too. No behaviour changes:
  downloads, release uploads and workflow dispatches work as before, over the
  same TLS setup, and a failed workflow dispatch is still reported as an error.
- [Fixed an intermittently failing JVM interop garbage-collection test][50]. It
  only passed when an unrelated collection happened to run at the right moment,
  so it failed at random on CI. No product code changed.
- [More Rust dependencies have been updated][49]: itertools, convert_case,
  path-absolutize, sha2, indicatif and multimap. No behaviour changes; release
  checksums are computed exactly as before.
- [The Rust platform dependencies have been updated][48]: dirs, sysinfo, windows
  and winreg. No behaviour changes. The Windows API bindings are now declared as
  Windows-only, which they always should have been (they no longer build on
  other platforms).
- [The Rust derive-macro dependencies have been updated][47]: syn 3, derive_more
  2 and strum 0.28. No behaviour changes; the parser produces the same AST and
  the same Java bindings as before.
- [The build tooling no longer depends on the unmaintained `serde_yaml`][45]. No
  behaviour changes; the generated CI workflows are byte-identical.
- [Rust dependencies have been brought up to date][42]. No behaviour changes;
  the parser produces the same AST and the same Java bindings as before.
- [Fixed a startup race in the local library repository server][41]. It
  announced itself as ready before it began accepting connections, so a client
  connecting in that window was refused.
- [The Rust toolchain has been updated to 1.98.1 (from 1.90)][40]. This covers
  the parser, the WASM and JNI builds of it, and the `./run` build CLI. No
  behaviour changes — the parser produces the same AST and the same Java
  bindings as before.
- [Editions and libraries are no longer downloaded from enso-org by
  default][412]. There is no default edition provider (it was
  `editions.release.enso.org`), and the standard edition no longer points at
  `libraries.release.enso.org`; libraries that are not bundled with the engine
  resolve from this fork's GitHub release, which publishes nothing yet. The
  bundled standard libraries (including `Standard.Image`) resolve as before. To
  download editions, list an edition provider under `edition-providers` in
  `global-config.yaml`.
- [Update to GraalVM 25.5][666]: polyglot Python is now Python 3.13, with
  GraalPy and GraalJS 25.5.

#### Enso Standard Library

- [PostgreSQL tables of other schemas can be picked, queried and uploaded to:
  `query (..Table_Name "orders" "sales")`. `update_rows` also takes whole
  numbers into smaller integer columns, and the server refuses a number that
  does not fit.][1323]
- [SQLite tables can do more, with the results of memory][1334]: `aggregate` has
  `Median`, `Percentile`, `Mode`, `Product`, `Shortest` and `Longest`, and
  `First` and `Last` can leave out missing values; `upper`, `lower` and `proper`
  know accents and `ß`; `reverse` and `regex_match` work. A whole number that is
  too large is `Nothing`, with a warning, and no longer the largest one there
  is. These operations use functions of Enso: a query with them runs only
  through Enso, and an index on `upper(name)` is not used.
- [Uploading to PostgreSQL is much faster: `select_into_database_table`,
  `update_rows` and the new `bulk_load` use `COPY`. Times are now cut to the
  microsecond, with a warning, rather than rounded.][1317]
- [`REGEXP` works in your own SQL on a SQLite database][1314]:
  `name REGEXP '^A'` finds a regular expression anywhere in the text.
- [Operations on database tables give the same results as in memory in many
  cases where they did not: `Column.sort` puts missing values last, a Boolean
  becomes `True` or `False` as text, special characters in a searched text are
  taken literally, and the remainder of a negative number is negative. Grouping
  by a computed column works in every database.][1327]
- [A date that does not exist, such as `29/02/2023`, is no longer read as the
  day before: it fails to parse. `Table.to_csv` works.][1327]
- [A function written in place for `by` of `sort`, or for `Vector.build` or a
  test group, gets parameters named for what they hold, such as `left` and
  `right`.][1246]
- [Dividing `Decimal` values no longer fails when the result has no exact
  decimal form, as `1 / 3` has none: it is rounded to 34 significant digits, as
  in `Decimal` columns.][1211]
- [`Column.day_of_week` counts from Sunday, as Excel does: Sunday is 1 and
  Saturday is 7. Before, Monday was 1 and Sunday was 7, so a workflow that uses
  these numbers gives other results, without an error. For the old numbers use
  `column.day_of_week Day_Of_Week.Monday`, or `day_of_week([Date], ..Monday)` in
  a table expression.][1234]
- [Table expressions have `substitute(text, old, new)`, to replace text as in
  Excel, without Excel's choice of which occurrence.][1247]
- [A week starts on Sunday by default everywhere, as in Excel: also for
  `Date_Period.Week` (`start_of`, `end_of`) and `Date_Column.first_of_week`,
  which started on Monday, and in the date pickers. Pass `Day_Of_Week.Monday`
  for the old results. Week numbers stay ISO 8601 weeks.][1201]
- [In memory, `Table.aggregate` and `Table.cross_tab` give their groups, and
  `cross_tab` its new columns, in the order in which they first appear in the
  table. Before, they came in no useful order, so a workflow that takes a group
  by its position gives another one. Databases still promise no order.][1290]
- [DuckDB's spatial functions work again, and distances and areas are right:
  London to Washington is 5,913 km, not 8,574 km. DuckDB and Parquet files need
  no network: the spatial extension is downloaded when it is first needed.
  `..GeoJSON` writes one collection, and with `feature_collection=False` one
  feature on each line.][1308]
- [A column can hold geometries: points, lines and polygons, of the type
  `Value_Type.Geometry` with its coordinate system. Geometries read from DuckDB
  or a Parquet file can be seen in the table and on the map, compared, grouped
  and joined, written to CSV as text, and loaded into DuckDB again.
  `Geometry.point` makes one. Two coordinate systems in one column or join are
  an error.][NNNN]
- [Spatial functions work on tables in memory, without a database or a network:
  `st_point` makes points from two columns, and `st_distance`, `st_area`,
  `st_perimeter` and `st_length` measure over the surface of the earth, in the
  unit you choose. `st_length` now measures a line; use `st_distance` for two
  points.][MMMM]
- [DuckDB is version 2.0. It opens database files made before, but DuckDB 1.5
  and older cannot open files it creates. SQL you write yourself may need a
  change: a lambda is now `lambda x: x + 1`, `~` finds a part of a text, and `%`
  or `//` by zero is an error.][1319]
- [SQL Server tables can be merged and cross joined, and values in them
  replaced. Deleting rows and filters with `and` or `or` work, and sums of whole
  numbers no longer overflow.][1272]
- [Date columns have more functions: `quarter`, `week_of_year` and
  `year_of_week` (ISO weeks), conversions to and from Unix time and Excel's date
  numbers, `time_of_day` of a `Date_Time` column, and `work_days_until` and
  `add_work_days` with holidays. All work in memory and in table expressions,
  where `weekday([Date])` works too, and all but the work day functions work on
  database columns.][1235]
- [`YXDB_Format.spatial_column_to_geojson` offers only spatial columns in its
  column dropdown, not the numbers and text beside them.][951]
- [`Table.expand_column` and `Table.expand_to_rows` convert a column whose
  values have no common type, such as numbers and text, to text and warn, as
  `union` does, instead of making a `Mixed` column.][1212]
- [Delimited files can be read and written with a delimiter longer than one
  character][1249], such as `..Delimited "||"`.
- [Selecting a node shows the arguments you most often change: `format` on
  `Data.read`, `Data.read_many` and `File.read`, `name_filter` on `Data.list`
  and `as` on `Table.set`.][940]
- [`aggregate` and `cross_tab` have two new aggregations][1239].
  `Weighted_Average` averages a column by the weights in another, and `Product`
  multiplies the values of a column. Weights that add up to 0 give `Nothing`,
  with a warning on an in-memory table. Database tables support
  `Weighted_Average`; only DuckDB can compute a `Product`.
- [PostgreSQL, DuckDB, SQLite and SQL Server tables can now do running totals,
  fill from the previous value, offset a column, also wrapping around, find
  duplicates, and `slice`, `reverse` and take the `last` row, without reading
  the table. The rows need an order: sort the table, or give it a primary
  key.][NNNN]
- [`Column.compute` and `Table.use_first_row_as_names` work on tables in
  PostgreSQL, DuckDB, SQLite and SQL Server, and `Table.column_info` gives
  missing and distinct values, minimum and maximum there too, without reading
  the table.][NNNN]
- [In PostgreSQL, DuckDB, SQL Server and SQLite, a value that `cast` or `parse`
  cannot convert becomes empty, with a warning that counts such values. Before,
  one bad value stopped the whole query, and SQLite turned it into 0. In SQL
  Server, a time without a zone is one of your computer's time zone, and a
  number keeps all its digits as text. A text with an exponent, such as `1e-05`,
  is no longer read as a number: it was not in memory, either.][NNNN]
- [`update_rows` and `delete_rows` on a database table of another schema change
  that table. Before, they changed the table of the same name in the
  connection's own schema.][1307]
- [A `limit` on a database table is kept when the table is read or viewed.
  Before, `table.limit 2 . read` gave every row.][1307]
- [`Date_Time`'s functions are documented with examples you can copy into the
  graph][903]
- [`Time_Of_Day`'s functions are documented with examples you can copy into the
  graph.][900]
- [The period and amount dropdowns of `Date` and `Date_Time` (`+`, `-`, `up_to`,
  `start_of` and so on) write `..Day`, `..Month`, `..Hour` rather than
  `Date_Period.Day`, like `Time_Of_Day`'s.][846]
- [Date_Time's functions have typed arguments with working widgets, including
  period dropdowns for start_of, end_of, + and -.][832]
- [`Time_Of_Day`'s functions have typed arguments with working widgets: `+` and
  `-` offer each time period and `Duration.new` for a custom amount, `start_of`
  and `end_of` write `..Hour`, `to_date_time` has a time zone dropdown, and
  `nanosecond` a checkbox.][829]
- [`Duration`'s functions are documented with examples you can copy into the
  graph, every argument has a typed widget, and `Duration.new` and the `of_`
  functions show their arguments][905]
- [`Date_Range`'s functions are documented with examples you can copy into the
  graph, every argument has a type, and `first`, `second` and `last` give the
  right dates for a decreasing range.][904]
- [`Period`'s functions are documented with examples you can copy into the
  graph, and every argument has a widget][902]
- [`Date`'s functions are documented with examples you can copy into the graph,
  and every argument has a widget][800]
- [`Date.yesterday` and `Date.tomorrow` give the day before and after
  today.][789]
- [`add_group_number ..Equal_Count` makes the number of groups you ask for in
  memory too, their sizes differing by at most one, the larger first, as
  databases do: 9 rows in 4 groups are 3, 2, 2 and 2, where memory made three
  groups of 3. Existing workflows can get other group numbers.][1322]
- [EDI files are read by the new Standard.EDI library; add
  `from Standard.EDI import all` to use `EDI_Format` by name.][733]
- [Fixed-width text files are read by the new Standard.Fixed_Width library; add
  `from Standard.Fixed_Width import all` to use `Fixed_Width_Format`.][734]
- [Alteryx `.yxdb` files are read by the new Standard.YXDB library; add
  `from Standard.YXDB import all` to use `YXDB_Format` by name.][736]
- [Excel workbooks are read and written by the new Standard.Excel library, and
  Standard.Table is about 25 MB smaller; add `from Standard.Excel import all` to
  use `Excel_Workbook` or `Excel_Format`, or `Date.from_excel` and
  `Date_Time.from_excel`.][737]
- [Standard.Database_Test_Suite: a conformance suite for database backends. A
  backend describes itself in a few lines and runs the same table and database
  tests as the built-in ones. The suite is not in the IDE installer; for now it
  can be used only from a source build of the repository, and publishing it for
  libraries outside the repository is tracked in #502.][492]
- [`cross_tab` and `transpose` work on tables in PostgreSQL, DuckDB, SQLite and
  SQL Server, without reading the table first. The names of the new columns are
  read when the component runs, up to 250 of them.][1325]
- [Connection, file format, return type and e-mail dropdowns list the installed
  libraries' choices, even those not imported yet][465]
- [SQL Server tables support `distinct`, row numbers, `take`, `drop` and
  `get_row`, and temporary tables there are temporary.][1288]
- [Redshift connections no longer read the PostgreSQL `.pgpass` file][464]: pass
  credentials explicitly or use AWS credentials.
- [PostgreSQL][481] and [SQLite][468] are now their own libraries,
  `Standard.Postgres` and `Standard.SQLite`: the IDE adds their imports where
  code uses them and fixes a project's `Main.enso` when it opens, and
  `Database.connect`'s list, `Data.read` of a SQLite file and saved PostgreSQL
  data links work without the import. Code run outside the IDE (`enso --run`),
  and `Generic_JDBC` connections to their URLs, need
  `from Standard.Postgres import all` or `from Standard.SQLite import all` added
  by hand.
- [SQL Server tables support column operations, such as text functions,
  rounding, date parts, `is_in` and `replace`. Powers, year differences and
  casts to `Decimal` give the right values there.][1311]
- [XML is now its own library, `Standard.XML`][521]: `XML_Document`,
  `XML_Element`, `XML_Error`, `XML_Format` and `Table.to_xml` are no longer part
  of `Standard.Base` and `Standard.Table`. `Data.read` and `Data.fetch` of XML
  work without the import, and the IDE adds `from Standard.XML import …` where
  code names an XML type, including when an older project opens. Code that calls
  `to_xml` on a table, and code run outside the IDE (`enso --run`), needs
  `from Standard.XML import all` added by hand, as does an import of the old
  module (`import Standard.Base.Data.XML.XML_Document`).
- [Every database connection can log its SQL queries][344], not only one opened
  from a data link: with the `Standard.Database.Connection` logger at `info`
  (the IDE's Log SQL queries setting), each statement is logged with the
  connection's URL, with common forms of a password in it masked. Only the SQL
  text is logged, never the values bound to a query's parameters.
- [A table in memory has `limit`, as a database table does, so a workflow with
  it runs on both.][1322]
- [`log_message` logs under a `User.` logger name, so the IDE can show your own
  log messages separately from the libraries'.][339]
- [Database connections and tables can be saved as local datalinks][276]:
  `save_as_data_link` now accepts a local `File` as well as an `Enso_File`. The
  password is stored as a local secret reference, not in the `.datalink` file.
- [`take` and `drop` of the first rows work on a database table that is not
  sorted; the database picks the rows.][1248]
- [Secrets work without Enso Cloud][262]: `Enso_Secret.create` and `get` keep
  secrets in an encrypted local file (`secret://name`), which can be used in
  HTTP headers, database credentials and datalinks. Without a `parent`,
  `Enso_Secret` calls are now local; pass a cloud folder as `parent` (or an
  `enso://` path) for Enso Cloud secrets.
- [AWS libraries updated][69]: `Standard.AWS` no longer ships the AWS SDK for
  Java v1, which reached end of support in December 2025; the AWS SDK for Java
  v2 moves to 2.55.6 (from 2.25.40) and the Redshift JDBC driver to 2.2.9 (from
  2.2.2). `AWS_Credential.Profile` can now use a profile that assumes a role
  (`role_arn`), and Redshift connections using AWS credentials no longer fail
  with a missing-class error for a Redshift Serverless endpoint or an
  assume-role profile. The standard `AWS_ENDPOINT_URL` environment variable is
  now honoured, and newer AWS regions are listed.
- [Database drivers updated][59]: PostgreSQL 42.7.13, SQLite 3.53.4, DuckDB
  1.5.5.1 and Microsoft SQL Server 13.6.0 (from 42.4.0, 3.46.1, 1.4.4 and
  13.2.1); H2, used only by the Generic JDBC tests, moves to 2.5.250. The
  Database, DuckDB and Microsoft test suites pass unchanged against real
  PostgreSQL and SQL Server servers. Snowflake and Redshift drivers are
  unchanged.
- [A handful of documented functions that showed the Enso logo instead of their
  own icon now show the right one][116]: their documentation named icons that
  don't exist (`conversion`, `date_and_time`, `Spatial`, `dice`, `enso_icon`),
  which silently fell back to the logo. They're corrected to the equivalent
  existing icons (`convert`, `datetime`, `spatial`, `random`, `enso_logo`
  respectively). Strava's `stats` function keeps its own `statistics` tag, which
  now has a real bar-chart icon rather than falling back to the logo too.

[1323]: https://github.com/jdunkerley/enso/pull/1323
[1317]: https://github.com/jdunkerley/enso/pull/1317
[1246]: https://github.com/jdunkerley/enso/pull/1246
[1334]: https://github.com/jdunkerley/enso/pull/1334
[1314]: https://github.com/jdunkerley/enso/pull/1314
[1211]: https://github.com/jdunkerley/enso/pull/1211
[1201]: https://github.com/jdunkerley/enso/pull/1201
[1307]: https://github.com/jdunkerley/enso/pull/1307
[NNNN]: https://github.com/jdunkerley/enso/pull/NNNN
[1327]: https://github.com/jdunkerley/enso/pull/1327
[NNNN]: https://github.com/jdunkerley/enso/pull/NNNN
[1290]: https://github.com/jdunkerley/enso/pull/1290
[1234]: https://github.com/jdunkerley/enso/pull/1234
[1157]: https://github.com/jdunkerley/enso/pull/1157
[1247]: https://github.com/jdunkerley/enso/pull/1247
[1212]: https://github.com/jdunkerley/enso/pull/1212
[1243]: https://github.com/jdunkerley/enso/pull/1243
[1012]: https://github.com/jdunkerley/enso/pull/1012
[1291]: https://github.com/jdunkerley/enso/pull/1291
[1256]: https://github.com/jdunkerley/enso/pull/1256
[1145]: https://github.com/jdunkerley/enso/pull/1145
[1249]: https://github.com/jdunkerley/enso/pull/1249
[1126]: https://github.com/jdunkerley/enso/pull/1126
[1225]: https://github.com/jdunkerley/enso/pull/1225
[1313]: https://github.com/jdunkerley/enso/pull/1313
[1202]: https://github.com/jdunkerley/enso/pull/1202
[1235]: https://github.com/jdunkerley/enso/pull/1235
[1258]: https://github.com/jdunkerley/enso/pull/1258
[1064]: https://github.com/jdunkerley/enso/pull/1064
[1312]: https://github.com/jdunkerley/enso/pull/1312
[NNNN]: https://github.com/jdunkerley/enso/pull/NNNN
[1147]: https://github.com/jdunkerley/enso/pull/1147
[1239]: https://github.com/jdunkerley/enso/pull/1239
[1006]: https://github.com/jdunkerley/enso/pull/1006
[1005]: https://github.com/jdunkerley/enso/pull/1005
[1272]: https://github.com/jdunkerley/enso/pull/1272
[1319]: https://github.com/jdunkerley/enso/pull/1319
[1308]: https://github.com/jdunkerley/enso/pull/1308
[NNNN]: https://github.com/jdunkerley/enso/pull/NNNN
[MMMM]: https://github.com/jdunkerley/enso/pull/MMMM
[997]: https://github.com/jdunkerley/enso/pull/997
[977]: https://github.com/jdunkerley/enso/pull/977
[1305]: https://github.com/jdunkerley/enso/pull/1305
[1171]: https://github.com/jdunkerley/enso/pull/1171
[1325]: https://github.com/jdunkerley/enso/pull/1325
[1231]: https://github.com/jdunkerley/enso/pull/1231
[976]: https://github.com/jdunkerley/enso/pull/976
[1222]: https://github.com/jdunkerley/enso/pull/1222
[1304]: https://github.com/jdunkerley/enso/pull/1304
[967]: https://github.com/jdunkerley/enso/pull/967
[1130]: https://github.com/jdunkerley/enso/pull/1130
[960]: https://github.com/jdunkerley/enso/pull/960
[953]: https://github.com/jdunkerley/enso/pull/953
[1306]: https://github.com/jdunkerley/enso/pull/1306
[1217]: https://github.com/jdunkerley/enso/pull/1217
[949]: https://github.com/jdunkerley/enso/pull/949
[940]: https://github.com/jdunkerley/enso/pull/940
[941]: https://github.com/jdunkerley/enso/pull/941
[1287]: https://github.com/jdunkerley/enso/pull/1287
[950]: https://github.com/jdunkerley/enso/pull/950
[952]: https://github.com/jdunkerley/enso/pull/952
[951]: https://github.com/jdunkerley/enso/pull/951
[933]: https://github.com/jdunkerley/enso/pull/933
[926]: https://github.com/jdunkerley/enso/pull/926
[1172]: https://github.com/jdunkerley/enso/pull/1172
[917]: https://github.com/jdunkerley/enso/pull/917
[912]: https://github.com/jdunkerley/enso/pull/912
[903]: https://github.com/jdunkerley/enso/pull/903
[900]: https://github.com/jdunkerley/enso/pull/900
[896]: https://github.com/jdunkerley/enso/pull/896
[878]: https://github.com/jdunkerley/enso/pull/878
[895]: https://github.com/jdunkerley/enso/pull/895
[891]: https://github.com/jdunkerley/enso/pull/891
[1288]: https://github.com/jdunkerley/enso/pull/1288
[846]: https://github.com/jdunkerley/enso/pull/846
[822]: https://github.com/jdunkerley/enso/pull/822
[1244]: https://github.com/jdunkerley/enso/pull/1244
[840]: https://github.com/jdunkerley/enso/pull/840
[1224]: https://github.com/jdunkerley/enso/pull/1224
[841]: https://github.com/jdunkerley/enso/pull/841
[844]: https://github.com/jdunkerley/enso/pull/844
[850]: https://github.com/jdunkerley/enso/pull/850
[832]: https://github.com/jdunkerley/enso/pull/832
[831]: https://github.com/jdunkerley/enso/pull/831
[830]: https://github.com/jdunkerley/enso/pull/830
[825]: https://github.com/jdunkerley/enso/pull/825
[829]: https://github.com/jdunkerley/enso/pull/829
[817]: https://github.com/jdunkerley/enso/pull/817
[809]: https://github.com/jdunkerley/enso/pull/809
[827]: https://github.com/jdunkerley/enso/pull/827
[1328]: https://github.com/jdunkerley/enso/pull/1328
[905]: https://github.com/jdunkerley/enso/pull/905
[904]: https://github.com/jdunkerley/enso/pull/904
[902]: https://github.com/jdunkerley/enso/pull/902
[800]: https://github.com/jdunkerley/enso/pull/800
[1322]: https://github.com/jdunkerley/enso/pull/1322
[795]: https://github.com/jdunkerley/enso/pull/795
[790]: https://github.com/jdunkerley/enso/pull/790
[789]: https://github.com/jdunkerley/enso/pull/789
[782]: https://github.com/jdunkerley/enso/pull/782
[788]: https://github.com/jdunkerley/enso/pull/788
[771]: https://github.com/jdunkerley/enso/pull/771
[735]: https://github.com/jdunkerley/enso/pull/735
[776]: https://github.com/jdunkerley/enso/pull/776
[758]: https://github.com/jdunkerley/enso/pull/758
[751]: https://github.com/jdunkerley/enso/pull/751
[733]: https://github.com/jdunkerley/enso/pull/733
[734]: https://github.com/jdunkerley/enso/pull/734
[736]: https://github.com/jdunkerley/enso/pull/736
[737]: https://github.com/jdunkerley/enso/pull/737
[654]: https://github.com/jdunkerley/enso/pull/654
[666]: https://github.com/jdunkerley/enso/pull/666
[694]: https://github.com/jdunkerley/enso/pull/694
[671]: https://github.com/jdunkerley/enso/pull/671
[655]: https://github.com/jdunkerley/enso/pull/655
[626]: https://github.com/jdunkerley/enso/pull/626
[642]: https://github.com/jdunkerley/enso/pull/642
[658]: https://github.com/jdunkerley/enso/pull/658
[662]: https://github.com/jdunkerley/enso/pull/662
[629]: https://github.com/jdunkerley/enso/pull/629
[622]: https://github.com/jdunkerley/enso/pull/622
[573]: https://github.com/jdunkerley/enso/pull/573
[574]: https://github.com/jdunkerley/enso/pull/574
[617]: https://github.com/jdunkerley/enso/pull/617
[607]: https://github.com/jdunkerley/enso/pull/607
[592]: https://github.com/jdunkerley/enso/pull/592
[593]: https://github.com/jdunkerley/enso/pull/593
[566]: https://github.com/jdunkerley/enso/pull/566
[570]: https://github.com/jdunkerley/enso/pull/570
[565]: https://github.com/jdunkerley/enso/pull/565
[552]: https://github.com/jdunkerley/enso/pull/552
[519]: https://github.com/jdunkerley/enso/pull/519
[514]: https://github.com/jdunkerley/enso/pull/514
[476]: https://github.com/jdunkerley/enso/pull/476
[913]: https://github.com/jdunkerley/enso/pull/913
[482]: https://github.com/jdunkerley/enso/pull/482
[466]: https://github.com/jdunkerley/enso/pull/466
[465]: https://github.com/jdunkerley/enso/pull/465
[116]: https://github.com/jdunkerley/enso/pull/116
[276]: https://github.com/jdunkerley/enso/pull/276
[1248]: https://github.com/jdunkerley/enso/pull/1248
[262]: https://github.com/jdunkerley/enso/pull/262
[255]: https://github.com/jdunkerley/enso/pull/255
[256]: https://github.com/jdunkerley/enso/pull/256
[264]: https://github.com/jdunkerley/enso/pull/264
[272]: https://github.com/jdunkerley/enso/pull/272
[279]: https://github.com/jdunkerley/enso/pull/279
[339]: https://github.com/jdunkerley/enso/pull/339
[342]: https://github.com/jdunkerley/enso/pull/342
[344]: https://github.com/jdunkerley/enso/pull/344
[343]: https://github.com/jdunkerley/enso/pull/343
[345]: https://github.com/jdunkerley/enso/pull/345
[347]: https://github.com/jdunkerley/enso/pull/347
[69]: https://github.com/jdunkerley/enso/pull/69
[70]: https://github.com/jdunkerley/enso/pull/70
[71]: https://github.com/jdunkerley/enso/pull/71
[72]: https://github.com/jdunkerley/enso/pull/72
[74]: https://github.com/jdunkerley/enso/pull/74
[117]: https://github.com/jdunkerley/enso/pull/117
[122]: https://github.com/jdunkerley/enso/pull/122
[123]: https://github.com/jdunkerley/enso/pull/123
[124]: https://github.com/jdunkerley/enso/pull/124
[125]: https://github.com/jdunkerley/enso/pull/125
[126]: https://github.com/jdunkerley/enso/pull/126
[127]: https://github.com/jdunkerley/enso/pull/127
[128]: https://github.com/jdunkerley/enso/pull/128
[129]: https://github.com/jdunkerley/enso/pull/129
[132]: https://github.com/jdunkerley/enso/pull/132
[133]: https://github.com/jdunkerley/enso/pull/133
[135]: https://github.com/jdunkerley/enso/pull/135
[187]: https://github.com/jdunkerley/enso/pull/187
[186]: https://github.com/jdunkerley/enso/pull/186
[174]: https://github.com/jdunkerley/enso/pull/174
[188]: https://github.com/jdunkerley/enso/pull/188
[219]: https://github.com/jdunkerley/enso/pull/219
[227]: https://github.com/jdunkerley/enso/pull/227
[226]: https://github.com/jdunkerley/enso/pull/226
[234]: https://github.com/jdunkerley/enso/pull/234
[235]: https://github.com/jdunkerley/enso/pull/235
[243]: https://github.com/jdunkerley/enso/pull/243
[246]: https://github.com/jdunkerley/enso/pull/246
[66]: https://github.com/jdunkerley/enso/pull/66
[65]: https://github.com/jdunkerley/enso/pull/65
[64]: https://github.com/jdunkerley/enso/pull/64
[14980]: https://github.com/enso-org/enso/pull/14980
[14989]: https://github.com/enso-org/enso/pull/14989
[33]: https://github.com/jdunkerley/enso/pull/33
[62]: https://github.com/jdunkerley/enso/pull/62
[61]: https://github.com/jdunkerley/enso/pull/61
[60]: https://github.com/jdunkerley/enso/pull/60
[59]: https://github.com/jdunkerley/enso/pull/59
[57]: https://github.com/jdunkerley/enso/pull/57
[56]: https://github.com/jdunkerley/enso/pull/56
[54]: https://github.com/jdunkerley/enso/pull/54
[53]: https://github.com/jdunkerley/enso/pull/53
[52]: https://github.com/jdunkerley/enso/pull/52
[51]: https://github.com/jdunkerley/enso/pull/51
[50]: https://github.com/jdunkerley/enso/pull/50
[49]: https://github.com/jdunkerley/enso/pull/49
[48]: https://github.com/jdunkerley/enso/pull/48
[47]: https://github.com/jdunkerley/enso/pull/47
[45]: https://github.com/jdunkerley/enso/pull/45
[42]: https://github.com/jdunkerley/enso/pull/42
[41]: https://github.com/jdunkerley/enso/pull/41
[40]: https://github.com/jdunkerley/enso/pull/40
[37]: https://github.com/jdunkerley/enso/pull/37
[39]: https://github.com/jdunkerley/enso/pull/39
[384]: https://github.com/jdunkerley/enso/pull/384
[412]: https://github.com/jdunkerley/enso/pull/412
[464]: https://github.com/jdunkerley/enso/pull/464
[468]: https://github.com/jdunkerley/enso/pull/468
[481]: https://github.com/jdunkerley/enso/pull/481
[492]: https://github.com/jdunkerley/enso/pull/492
[521]: https://github.com/jdunkerley/enso/pull/521
[1311]: https://github.com/jdunkerley/enso/pull/1311

# Enso 2026.1

#### Enso IDE

- [Add component alignment options][14590].
- [Components have Expanded/Collapsed modes][14678]. The effect is visible in
  Table.input components.
- [Text widgets have a fixed maximum size in collapsed mode][14775]
- [Fixed uploading corrupted projects to the cloud storage][14805]
- [Drive is now a separate panel instead of tab.][14807]
- [Fixed <kbd>Ctrl</kbd>-clicking enso:// links][14820]
- [Opened project's Language Server process is restarted after a crash][14832].
- [Geo Map Visualization may display GeoSpatial data][14859]
- [Component height can be resized][14849]
- [Add right click menu for multiple components][14640].
- [Execution can be scheduled for the specific version tag][14883]
- [Add component spacing options][14888]
- [When resizing component, other components are moved to make room][14904]
- [A comment can be attached to the asset version][14923]
- [New tabular view of session log with filtering][14953]
- [Input ports no longer highlight on hover unless being connected to][14968]
- [Fix duplicated entries in Component Browser][14974]. The overshadowed methods
  from parent types are no longer displayed.
- [AI mode in Component Browser now uses underlying claude agent][14987]. The
  user has to have authorized Claude CLI executable in path.
- [Usage page with cloud executions statistics available for Team users in
  Settings][14952]
- Minimum supported macOS version is now 12 (Monterey); Electron 41 no longer
  runs on Big Sur.

[14590]: https://github.com/enso-org/enso/pull/14590
[14678]: https://github.com/enso-org/enso/pull/14678
[14775]: https://github.com/enso-org/enso/pull/14775
[14805]: https://github.com/enso-org/enso/pull/14805
[14807]: https://github.com/enso-org/enso/pull/14807
[14820]: https://github.com/enso-org/enso/pull/14820
[14832]: https://github.com/enso-org/enso/pull/14832
[14859]: https://github.com/enso-org/enso/pull/14859
[14849]: https://github.com/enso-org/enso/pull/14849
[14640]: https://github.com/enso-org/enso/pull/14640
[14883]: https://github.com/enso-org/enso/pull/14883
[14888]: https://github.com/enso-org/enso/pull/14888
[14904]: https://github.com/enso-org/enso/pull/14904
[14823]: https://github.com/enso-org/enso/pull/14823
[14953]: https://github.com/enso-org/enso/pull/14953
[14968]: https://github.com/enso-org/enso/pull/14968
[14974]: https://github.com/enso-org/enso/pull/14974
[14987]: https://github.com/enso-org/enso/pull/14987
[14952]: https://github.com/enso-org/enso/pull/14952

#### Enso Standard Library

- [Multiline if_then_else][14522].
- [Using dual JVM mode for `Standard.Microsoft`][14476].
- [Standard.Test pending field is lazy][14536].
- [Using dual JVM mode for `Standard.AWS`][14568].
- [Running `Standard.Tableau` in dual JVM mode][14607].
- [Polishing Standard.Test API][14599].
- [Add Amazon SES email provider][14597]
- [Support for reading Alteryx YXDB files][14602].
- [Salesforce OAuth support.][14550]
- [Launching another Enso process via `Process_Builder`][14753]
- [Redshift schema support.][14735]
- [`Process_Builder.set_env`.][14799]
- [Expanded S3 API with versions and signed uri][14831]
- [Support for reading JSON data from database connections.][14872]
- [Support for Salesforce reporting API][14901]
- [Add Redshift bulk loading][14860]
- [JSON functions on Table and Column. XML and Hashset fixes.][14884]
- [Add last_index_of][14903]
- [Add pad_left and pad_right][14922]
- [More control over when in write operation for post and process.][14930]
- [Improve database write performance][14960]
- [Hiding `Prim_Text_Helper` from the API][14979]
- [Add reverse][14931]
- [Support for Spatial aggregates and making lines and polygons.][14973]

[14522]: https://github.com/enso-org/enso/pull/14522
[14476]: https://github.com/enso-org/enso/pull/14476
[14536]: https://github.com/enso-org/enso/pull/14536
[14568]: https://github.com/enso-org/enso/pull/14568
[14607]: https://github.com/enso-org/enso/pull/14607
[14599]: https://github.com/enso-org/enso/pull/14599
[14597]: https://github.com/enso-org/enso/pull/14597
[14602]: https://github.com/enso-org/enso/pull/14602
[14550]: https://github.com/enso-org/enso/pull/14550
[14753]: https://github.com/enso-org/enso/pull/14753
[14735]: https://github.com/enso-org/enso/pull/14735
[14799]: https://github.com/enso-org/enso/pull/14799
[14831]: https://github.com/enso-org/enso/pull/14831
[14872]: https://github.com/enso-org/enso/pull/14872
[14901]: https://github.com/enso-org/enso/pull/14901
[14860]: https://github.com/enso-org/enso/pull/14860
[14884]: https://github.com/enso-org/enso/pull/14884
[14903]: https://github.com/enso-org/enso/pull/14903
[14922]: https://github.com/enso-org/enso/pull/14922
[14930]: https://github.com/enso-org/enso/pull/14930
[14960]: https://github.com/enso-org/enso/pull/14960
[14931]: https://github.com/enso-org/enso/pull/14931
[14979]: https://github.com/enso-org/enso/pull/14979
[14973]: https://github.com/enso-org/enso/pull/14973

#### Enso Language & Runtime

- [`Panic.rethrow` keeps original location][14480]
- [Use `State.get if_missing` to avoid too frequent `Panic.throw`][14490]
- [Lazily initialized local variables with `Ref.new lazy=True`][14554].
- [Flush system caches via `Runtime.gc`][14557]
- [Removing `catch_primitive` from the API][14676]
- [`polyglot java import` loads classes from HotSpot JVM][14798]
- [Require opt-in to prefer local libraries][14885]
- [One log file per execution][14893]
- [Opt-in to get more detailed logs][14895]
- [Automatically apply tail call optimizations][14933]
- [`from Xyz import to_text` can import extension methods][14949]

[14480]: https://github.com/enso-org/enso/pull/14480
[14490]: https://github.com/enso-org/enso/pull/14490
[14536]: https://github.com/enso-org/enso/pull/14554
[14557]: https://github.com/enso-org/enso/pull/14557
[14676]: https://github.com/enso-org/enso/pull/14676
[14798]: https://github.com/enso-org/enso/pull/14798
[14885]: https://github.com/enso-org/enso/pull/14885
[14893]: https://github.com/enso-org/enso/pull/14893
[14895]: https://github.com/enso-org/enso/pull/14895
[14933]: https://github.com/enso-org/enso/pull/14933
[14949]: https://github.com/enso-org/enso/pull/14949

# Enso 2025.3

#### Enso IDE

- [Resizing the right panel no longer causes content reflow][13976].
- [Allow selecting target type for Any.to method][13685].
- [Command Palette to search for arbitrary actions][13658]
- [Fix mouse interactions with JSON visualization][13971]
- [There is no need for adding `--no-sandbox` flag in Ubuntu anymore][13990].
- [The documentation panel opens to the scroll position at last close][13647]
- [Autocompletion for Column methods in table expressions][13797]
- [Autocompletion for Column names in table expressions][13848]
- [When connecting to port a value with additional type, a necessary type cast
  is included][14028]
- [Function docs in autocomplete in table expressions][14059]
- [Many CLI arguments removed][14069]
- [Support opening project by clicking on link in documentation][14136]
- [Images may be added to assets descriptions][14247]
- [Dragging edges from plus button on nodes is now possible][14246]
- [JSON and SQL visualizations' content may be now selected and copied][14262]
- [SQL visualization displays interpolated parameters properly][14262]
- [Added immediate rename of user created components][14209]
- [Multiple opened projects' tabs are now allowed][14215]
- [Required arguments now have an arrow displayed on top of the port][14270]
- [Connections between components may be selected with click][14311] and deleted
  with <kbd>Delete</kbd> key.
- [Improved visuals of high components][14267]. Their contents is aligned to
  top.
- [Context menu for connections][14325].
- [Warnings and Errors no longer become transparent][14388]
- [`--headless` flag to run a project without the User Interface][14310]
- ["Delete and Connect Around" option in node's menu][14403]
- [GeoMap visualization is now working without need of Mapbox Token in
  environment][14429]
- [Fix non-visible button and wrong layout in GeoMap Visualization][14443]
- [Added additonal file and site options for MS365 credentials][14477]
- [Maximum height of the file browser is slightly reduced][14467]
- [Fix mispositioned bottom panel][14506]
- ["Paste component" option in graph menu][14504]
- [Fix bug where Table Expressions weren't saved after finishing edit by mouse
  click][14500]
- [Fix "What's new", "Documentation" and similar buttons opening external page
  twice][14507]
- [Add `Date_Time_Column.set_time_zone` and `.at_time_zone` to in-memory
  tables.][14591]
- [Fixed copying projects from Team directory to Local][14797]

[13685]: https://github.com/enso-org/enso/pull/13685
[13658]: https://github.com/enso-org/enso/pull/13658
[13971]: https://github.com/enso-org/enso/pull/13971
[13990]: https://github.com/enso-org/enso/pull/13990
[13647]: https://github.com/enso-org/enso/pull/13647
[13797]: https://github.com/enso-org/enso/pull/13797
[13848]: https://github.com/enso-org/enso/pull/13848
[14028]: https://github.com/enso-org/enso/pull/14028
[13976]: https://github.com/enso-org/enso/pull/13976
[14059]: https://github.com/enso-org/enso/pull/14059
[14069]: https://github.com/enso-org/enso/pull/14069
[14136]: https://github.com/enso-org/enso/pull/14136
[14247]: https://github.com/enso-org/enso/pull/14247
[14262]: https://github.com/enso-org/enso/pull/14262
[14246]: https://github.com/enso-org/enso/pull/14246
[14209]: https://github.com/enso-org/enso/pull/14209
[14215]: https://github.com/enso-org/enso/pull/14215
[14270]: https://github.com/enso-org/enso/pull/14270
[14310]: https://github.com/enso-org/enso/pull/14310
[14311]: https://github.com/enso-org/enso/pull/14311
[14267]: https://github.com/enso-org/enso/pull/14267
[14325]: https://github.com/enso-org/enso/pull/14325
[14388]: https://github.com/enso-org/enso/pull/14388
[14403]: https://github.com/enso-org/enso/pull/14403
[14429]: https://github.com/enso-org/enso/pull/14429
[14443]: https://github.com/enso-org/enso/pull/14443
[14477]: https://github.com/enso-org/enso/pull/14477
[14467]: https://github.com/enso-org/enso/pull/14467
[14506]: https://github.com/enso-org/enso/pull/14506
[14504]: https://github.com/enso-org/enso/pull/14504
[14500]: https://github.com/enso-org/enso/pull/14500
[14507]: https://github.com/enso-org/enso/pull/14507
[14591]: https://github.com/enso-org/enso/pull/14591
[14797]: https://github.com/enso-org/enso/pull/14797

#### Enso Standard Library

- [Implement `Text_Column` for in-memory backend.][13769]
- [Implement `Text_Column.to_case` for in-memory backend.][13769]
- [Add support for gzip encoded return from web APIs.][14026]
- [Fixes for JDBC connection and schema support for SQL Server.][14039]
- [Change Column.length to Column.row_count.][14085]
- [Add Text_Column.length and Text_Column.char_length.][14091]
- [Add EDI_Format and support for reading ANSI X12 EDI files.][14158]
- [Add support for reading xlsb Excel file format][14157]
- [Add Text_Column.upper and Text_Column.lower.][14179]
- [Microsoft 365 OAuth support.][14135]
- [Add Text_Column.proper and Rename Case.Title->Case.Proper.][14184]
- [Snowflake stage support for reading and writing files.][14210]
- [Snowflake file format and copy into support.][14221]
- [Snowflake bulk load API.][14230]
- [Add error_on_missing_columns to more methods.][14236]
- [Add `OneDrive_File` to Microsoft 365 implementation.][14237]
- [Progress of `Runtime.sleep` visualized.][14275]
- [Add `Email.send`][14258]
- [Full DuckDB Dialect.][14298]
- [Initial Spatial support within DuckDB.][14331]
- [Add email SMTP support.][14350]
- [Read files into DuckDB both spatial and not.][14367]
- [Implement Text_Column to_case for DB backends.][14386]
- [Implement bulk loading to DuckDB.][14402]
- [Implement `Text_Column.text_mid` for in-memory and database backends.][14420]
- [Initial file writing from DuckDB.][14421]
- [Parquet file reading and writing, DuckDB formats.][14427]
- [Add Text_Column.index_of][14428]
- [Trigonometry and other maths function on Column.][14433]
- [Implement `Text_Column.left, right, and mid` for in-memory and database
  backends.][14420]
- [Support for reading JSON lines files.][14439]
- [Add Custom SQL to in database aggregates.][14472]
- [Add spatial functions and `write_spatial_file` to DuckDB.][14488]
- [Add spatial function support to expressions.][14492]
- [Add `Date_Column` class, and `first_of_month` and `end_of_month`.][14485]
- [Add `OneDrive.write` allowing a first API to write to OneDrive.][14494]
- [Add `Grouping_Method.Equal_Sum` for database backends.][14528]
- [Add `Grouping_Method.Standard_Deviation` for database backends.][14546]
- [Default `Data.fetch` auto-detect to plain text or XML in certain
  cases][14648]
- [Add `Date_Time_Column.to_utc`.][14649]
- [Add `Date_Column.first_of_week`.][14674]

[13769]: https://github.com/enso-org/enso/pull/13769
[14026]: https://github.com/enso-org/enso/pull/14026
[14039]: https://github.com/enso-org/enso/pull/14039
[14085]: https://github.com/enso-org/enso/pull/14085
[14091]: https://github.com/enso-org/enso/pull/14091
[14135]: https://github.com/enso-org/enso/pull/14135
[14158]: https://github.com/enso-org/enso/pull/14158
[14157]: https://github.com/enso-org/enso/pull/14157
[14179]: https://github.com/enso-org/enso/pull/14179
[14184]: https://github.com/enso-org/enso/pull/14184
[14210]: https://github.com/enso-org/enso/pull/14210
[14221]: https://github.com/enso-org/enso/pull/14221
[14230]: https://github.com/enso-org/enso/pull/14230
[14236]: https://github.com/enso-org/enso/pull/14236
[14237]: https://github.com/enso-org/enso/pull/14237
[14275]: https://github.com/enso-org/enso/pull/14275
[14258]: https://github.com/enso-org/enso/pull/14258
[14298]: https://github.com/enso-org/enso/pull/14298
[14331]: https://github.com/enso-org/enso/pull/14331
[14350]: https://github.com/enso-org/enso/pull/14350
[14367]: https://github.com/enso-org/enso/pull/14367
[14386]: https://github.com/enso-org/enso/pull/14386
[14402]: https://github.com/enso-org/enso/pull/14402
[14420]: https://github.com/enso-org/enso/pull/14420
[14421]: https://github.com/enso-org/enso/pull/14421
[14427]: https://github.com/enso-org/enso/pull/14427
[14428]: https://github.com/enso-org/enso/pull/14428
[14433]: https://github.com/enso-org/enso/pull/14433
[14420]: https://github.com/enso-org/enso/pull/14420
[14439]: https://github.com/enso-org/enso/pull/14439
[14472]: https://github.com/enso-org/enso/pull/14472
[14485]: https://github.com/enso-org/enso/pull/14485
[14488]: https://github.com/enso-org/enso/pull/14488
[14492]: https://github.com/enso-org/enso/pull/14492
[14494]: https://github.com/enso-org/enso/pull/14494
[14528]: https://github.com/enso-org/enso/pull/14528
[14546]: https://github.com/enso-org/enso/pull/14528
[14648]: https://github.com/enso-org/enso/pull/14648
[14649]: https://github.com/enso-org/enso/pull/14649
[14674]: https://github.com/enso-org/enso/pull/14674

#### Enso Language & Runtime

- [Special handling of if ... then ... else construct][11365]
- [Enso is "conversion and equality oriented" language][14133]
- [Moving >, >=, <, <= to types where such operators make sense][14017]
- [Moving warning releated methods outside of `Any`][13978]
- [Moving error relelated methods outside of `Any`][14003]
- [Defining to_text & co. as extension methods][14050]
- [Register and `lookup_services` in package.yaml][11868]
- [Open type check `Type&Any` lets all visible types thru][13225]
- [Removal of --no-global-cache option][13909]
- [Launching ydoc-server together with language-server][13178]
- [Autocompletion for table expression builtin functions in table
  expressions][13914]
- [Autocompletion for table expression operators and operands][13917]
- [Update to GraalVM 25.0.1][14233]
- [Apply block argument to non-application expression][14249]

[11365]: https://github.com/enso-org/enso/pull/11365
[14133]: https://github.com/enso-org/enso/pull/14133
[14017]: https://github.com/enso-org/enso/pull/14017
[14003]: https://github.com/enso-org/enso/pull/14003
[13978]: https://github.com/enso-org/enso/pull/13978
[14050]: https://github.com/enso-org/enso/pull/14050
[11868]: https://github.com/enso-org/enso/pull/11868
[13225]: https://github.com/enso-org/enso/pull/13225
[13909]: https://github.com/enso-org/enso/pull/13909
[13178]: https://github.com/enso-org/enso/pull/13178
[13914]: https://github.com/enso-org/enso/pull/13914
[13917]: https://github.com/enso-org/enso/pull/13917
[14233]: https://github.com/enso-org/enso/pull/14233
[14249]: https://github.com/enso-org/enso/pull/14249

# Enso 2025.2

#### Enso IDE

- [Add syntax highlighting for Table expressions][12778]
- [Allow adding and reordering component group arguments][12850]
- [Display component evaluation progress][12913]
- [Editing multiline text literals is now supported][12774]
- [Type annotations are now visible in the graph editor][12751]
- [Component Browser shows methods with respect to possible type casts][12751]
- [Add option to browse cloud for secret values][12953]
- [Add option to create a new secret in the graph editor's cloud browser][12985]
- [Allow editing grouped component argument names.][13014]
- [Add ability to inspect column, row and value from right click on table
  viz][12986]
- [Add option to browse cloud for folders][13117]
- [File Browser Widget: Add ability to filter files by extension][13048]
- [Add keyboard shortcuts for formatting documentation][13134]
- [New right-side panel][13135], unified between tabs.
- [Allow selecting expected types for arguments of grouped components.][13161]
- [Component documentation now uses Markdown instead of a custom Markdown-like
  format][13203]
- [Methods for ‘intersection’ types are now visible in Component
  Browser.][13266]
- [Allow marking grouped component arguments as required or providing a default
  value.][13254]
- [New Right Panel Tab with Markdown Description Editor][13347]
- [Panic on unresolved type checks in the IDE][13467]
- [Fixed a bug, where "Free plan" user was redirected to Cloud directory,
  resulting in an Error page without option of returning back to Local.][13366]
- ["Grouped Components" are renamed to "User Defined Components"][13389]
- [Allow displaying cloud images using enso:// url in documentation][13419]
- [File Browser Widget is used when editing file paths to datalinks][13439]
- [When creating a node using the button on the port, the button can be dragged
  to set its location][13598]
- [Graph is not moved when showing/resizing side panels.][13557]
- [Add "Invite" button to the top bar when using a team or higher plan][13522]
- ["Welcome Project" is automatically opened for new users][13479]
- [Project and Setting tab may be now closed with shortcut][13604]. On
  Windows/Linux <kbd>Ctrl</kbd>+<kbd>W</kbd> or <kbd>Ctrl</kbd> + <kbd>F4</kbd>;
  on macOS: <kbd>⌘</kbd> + <kbd>W</kbd>.
- [Improved Graph Editor's Top Bar responsiveness to width change.][13726]
- [Changed animation of tabs highlight.][13726]
- [Fixed hybrid project progress being lost in some circumstances][14066]
- [Add rand, uuid, tomorrow, yesterday and randbetween][14071]

[12774]: https://github.com/enso-org/enso/pull/12774
[12778]: https://github.com/enso-org/enso/pull/12778
[12850]: https://github.com/enso-org/enso/pull/12850
[12913]: https://github.com/enso-org/enso/pull/12913
[12751]: https://github.com/enso-org/enso/pull/12751
[12953]: https://github.com/enso-org/enso/pull/12953
[12985]: https://github.com/enso-org/enso/pull/12985
[13014]: https://github.com/enso-org/enso/pull/13014
[12986]: https://github.com/enso-org/enso/pull/12986
[13117]: https://github.com/enso-org/enso/pull/13117
[13048]: https://github.com/enso-org/enso/pull/13048
[13134]: https://github.com/enso-org/enso/pull/13134
[13135]: https://github.com/enso-org/enso/pull/13135
[13161]: https://github.com/enso-org/enso/pull/13161
[13203]: https://github.com/enso-org/enso/pull/13203
[13266]: https://github.com/enso-org/enso/pull/13266
[13254]: https://github.com/enso-org/enso/pull/13254
[13347]: https://github.com/enso-org/enso/pull/13347
[13467]: https://github.com/enso-org/enso/pull/13467
[13366]: https://github.com/enso-org/enso/pull/13366
[13389]: https://github.com/enso-org/enso/pull/13389
[13419]: https://github.com/enso-org/enso/pull/13419
[13439]: https://github.com/enso-org/enso/pull/13439
[13598]: https://github.com/enso-org/enso/pull/13598
[13557]: https://github.com/enso-org/enso/pull/13557
[13522]: https://github.com/enso-org/enso/pull/13522
[13479]: https://github.com/enso-org/enso/pull/13479
[13604]: https://github.com/enso-org/enso/pull/13604
[13726]: https://github.com/enso-org/enso/pull/13726
[14066]: https://github.com/enso-org/enso/pull/14066
[14071]: https://github.com/enso-org/enso/pull/14071

#### Enso Standard Library

- [Support for reading fixed-width-column data files.][12726]
- [Added `row_limit` parameter to the `Fixed_Width` format.][12950]
- [Add Tableau Hyper write support][12900]
- [Support character encodings when reading fixed-width files.][13138]
- [Initial Microsoft Azure support][13144]
- [Column inference for fixed-width files.][13240]
- [Specify fixed-width file layout with a `Vector` or `Column` of
  widths.][13240]
- [Use `Filter_Condition.Predicate` to provide custom condition.][13460]
- [Support `skip_rows` and `on_empty_field` for fixed-width files.][13240]
- [Add Google_Sheets.read][13307]
- [Align the Generic JDBC Connection with the main Connection type][13365]
- [Add `execute_query` to the `Connection` types.][13415]
- [`Meta.meta` recognizes functions as `Meta.Function`][13443]
- [`Meta.Unresolved_Symbol` renamed to `Meta.Unresolved`][13443]
- [Remane Google_Api library to Google][13436]
- [Data.read_many now returns the read path as a char field][13475]
- [Add prototype `find_group_number` function to Table][13487]
- [Add support for custom and empty line endings to the fixed-width file format]
  [13554]
- [In-memory table `add_group_number` supports `Equal_Sum`.][13819]
- [In-memory table `add_group_number` supports `Standard_Deviation`.][13895]
- [Added `Data.fetch_many` to allow throttle fetching of APIs.][13999]

[12726]: https://github.com/enso-org/enso/pull/12726
[12950]: https://github.com/enso-org/enso/pull/12950
[12900]: https://github.com/enso-org/enso/pull/12900
[13138]: https://github.com/enso-org/enso/pull/13138
[13144]: https://github.com/enso-org/enso/pull/13144
[13240]: https://github.com/enso-org/enso/pull/13240
[13307]: https://github.com/enso-org/enso/pull/13307
[13460]: https://github.com/enso-org/enso/pull/13460
[13365]: https://github.com/enso-org/enso/pull/13365
[13415]: https://github.com/enso-org/enso/pull/13415
[13415]: https://github.com/enso-org/enso/pull/13443
[13436]: https://github.com/enso-org/enso/pull/13436
[13443]: https://github.com/enso-org/enso/pull/13443
[13475]: https://github.com/enso-org/enso/pull/13475
[13487]: https://github.com/enso-org/enso/pull/13487
[13554]: https://github.com/enso-org/enso/pull/13554
[13819]: https://github.com/enso-org/enso/pull/13819
[13895]: https://github.com/enso-org/enso/pull/13895
[13999]: https://github.com/enso-org/enso/pull/13999

#### Enso Language & Runtime

- [Allow optional path for `--jvm` option of `project-manager`][13225]
- [Prevent `Meta` access to private constructors and private fields][12905]
- [Encapsulating Private_Access constructor][12976]
- [Upgrading Truffle][12500] (including its
  [JavaScript](https://www.graalvm.org/javascript/) and
  [Python](https://www.graalvm.org/python/)) to version `24.2.0`.
- [Upgrade GraalVM from JDK 21 to JDK 24][12855]
- [Use JAVA_TOOL_OPTIONS env variable to alter JVM arguments][13256]
- [Check private access at resolution, not on invocation][13392]

[12500]: https://github.com/enso-org/enso/pull/12500
[12976]: https://github.com/enso-org/enso/pull/12976
[12855]: https://github.com/enso-org/enso/pull/12855
[12905]: https://github.com/enso-org/enso/pull/12905
[13225]: https://github.com/enso-org/enso/pull/13225
[13256]: https://github.com/enso-org/enso/pull/13256
[13392]: https://github.com/enso-org/enso/pull/13392

# Enso 2025.1

#### Enso IDE

- [ENSO_IDE_MAPBOX_API_TOKEN environment variable should be provided to enable
  GeoMap visualization][11889].
- [Round ‘Add component’ button under the component menu replaced by a small
  button protruding from the output port.][11836].
- [Quick Fix Import Button][12051].
- [Fixed nodes being selected after deleting other nodes or connections.][11902]
- [Redo stack is no longer lost when interacting with text literals][11908].
- [Copy button on error message is fixed][12133].
- [Tooltips are hidden when clicking on a button][12067].
- [Fixed bug when clicking header in Table Editor Widget didn't start editing
  it][12064]
- [When editing cells or header names in Table Editor Widget, `tab` and `enter`
  keys jumps to next cell/ next row respectively.][12129]
- [Fixed bugs occurring after renaming project from within graph editor][12106].
- [Users having "Team" plan or above may now access shared directories in Cloud
  File Browser][12208]
- [Added support for rendering numbered and nested lists][12190].
- [Added buttons for editing top-level markdown elements in the documentation
  panel][12217].
- [Removed `#` from default colum name][12222]
- [Cloud File Browser will display input for file name in components writing to
  (new) files.][12228]
- [Cloud File Browser allows adding new directory in "writing"
  components][12275]
- [In the documentation panel, text can now be made bold or italic using
  buttons][12341]
- [Cloud File Browser allows renaming existing directories in "writing"
  components][12323]
- [New Component Browser displaying list of groups][12386]
- ["Insert link" button added to documentation panel][12365]
- [Cloud File Browser, when opened first time after opening project, shows and
  highlights the currently set file][12184]
- [It's easier to write numeric/text nodes in Component Browser][12420]. When
  typing digits only, any names containing digits are not the best match
  anymore. Also unclosed text literals will be automatically closed.
- [Use server side filtering and sorting in table viz][12272]. Table viz rows
  are lazly loaded and filtering/sorting is done serverside improving experience
  for large datasets.
- [Disable heatmap and histogram viz][12475].
- [Component Browser displays short summary of component's documentation][12459]
- [Fixed color picker for selected nodes][12508]
- [Updated Top Bar actions menu and made zoom controls always visible.][12496]
- [Warning and Error messages does not obstruct output port][12482] - they
  become semi-transparent on port hover and pass all mouse interactions.
- [For some types, Component Browser display special "suggestions" group][12477]
- [Nested dropdowns are supported for Selection widget.][12548]
- [Native Image mode is now on by default][12515]
- [join_kind dropdown has icons to show how joins work][12502]
- [Output port ‘plus’ button is hidden if there are existing outgoing
  connections][12576]
- [Navigate up button for file browser and collapsed components][12603]
- [Resizing visualization in Table.input component resizes the table widget
  too][12643]
- [File Browser Widget warns when trying to override an existing file][12644]
- [Add right-click context menu to the graph editor background][12601]
- [Fixed appearance of Cloud Browser scrollbars][12831]

[11889]: https://github.com/enso-org/enso/pull/11889
[11836]: https://github.com/enso-org/enso/pull/11836
[12051]: https://github.com/enso-org/enso/pull/12051
[11902]: https://github.com/enso-org/enso/pull/11902
[11908]: https://github.com/enso-org/enso/pull/11908
[12133]: https://github.com/enso-org/enso/pull/12133
[12067]: https://github.com/enso-org/enso/pull/12067
[12064]: https://github.com/enso-org/enso/pull/12064
[12129]: https://github.com/enso-org/enso/pull/12129
[12106]: https://github.com/enso-org/enso/pull/12106
[12208]: https://github.com/enso-org/enso/pull/12208
[12190]: https://github.com/enso-org/enso/pull/12190
[12222]: https://github.com/enso-org/enso/pull/12222
[12228]: https://github.com/enso-org/enso/pull/12228
[12217]: https://github.com/enso-org/enso/pull/12217
[12275]: https://github.com/enso-org/enso/pull/12275
[12341]: https://github.com/enso-org/enso/pull/12341
[12323]: https://github.com/enso-org/enso/pull/12323
[12386]: https://github.com/enso-org/enso/pull/12386
[12365]: https://github.com/enso-org/enso/pull/12365
[12184]: https://github.com/enso-org/enso/pull/12184
[12420]: https://github.com/enso-org/enso/pull/12420
[12272]: https://github.com/enso-org/enso/pull/12272
[12475]: https://github.com/enso-org/enso/pull/12475
[12459]: https://github.com/enso-org/enso/pull/12459
[12508]: https://github.com/enso-org/enso/pull/12508
[12496]: https://github.com/enso-org/enso/pull/12496
[12482]: https://github.com/enso-org/enso/pull/12482
[12477]: https://github.com/enso-org/enso/pull/12477
[12548]: https://github.com/enso-org/enso/pull/12548
[12515]: https://github.com/enso-org/enso/pull/12515
[12502]: https://github.com/enso-org/enso/pull/12502
[12576]: https://github.com/enso-org/enso/pull/12576
[12603]: https://github.com/enso-org/enso/pull/12603
[12643]: https://github.com/enso-org/enso/pull/12643
[12644]: https://github.com/enso-org/enso/pull/12644
[12601]: https://github.com/enso-org/enso/pull/12603
[12831]: https://github.com/enso-org/enso/pull/12831

#### Enso Standard Library

- [Allow using `/` to access files inside a directory reached through a data
  link.][11926]
- [Reducing helper methods in `Standard.Base.Meta`.][12031]
- [Added Table.offset][12071]
- [Implemented Generic JDBC connections.][12073]
- [Added Column.offset][12092]
- [Progress API][12163]
- [When reading a Delimited file, if a row with more columns than expected is
  encountered, extra columns can be added to the result.][12231]
  - In `Delimited` format, the `keep_invalid_rows` setting has been renamed to
    `on_invalid_rows`. The default behaviour was also changed to add any extra
    columns instead of discarding them.
- [Added DB_Table.offset for SQLServer][12206]
- [Added DB_Table.offset for Snowflake, Postgres, SQLite][12251]
- [Support for key-pair authentication in Snowflake connector.][12247]
- [Support for generic JDBC connections through external drivers.][12300]
- [Support for basic arithmetic operations as numbers in Expressions.][12297]
- [Support for Regular Expressions in Enso Expressions.][12320]
- [Support for pi() and e() in Enso Expressions.][12367]
- [xlsx reader now does not read empty rows from the end of a worksheet][12345]
- [Generic JDBC connections can be created with `Database.connect`.][12331]
- [Added Table.generate_rows][12413]
- [Added Regex_match to filter. Added Column.regex_match. Support for
  regex_match in the expression language][12492]
- [Added `add_group_number` for Postgres and SQLite.][12574]
- [Added `add_group_number` for Snowflake and SQLServer.][12590]
- [Added `skip_nothing` and `report_unmatched` arguments to `Vector.zip`][12626]
- [Changed in-memory `Column.zip` to match `Table.zip`, removing the `function`
  parameter][12626]
- [Added Regex_match for Postgres][12663]
- [Added Regex_match for Snowflake][12671]
- [Replace `use_bankers` flag with `Rounding_Mode` in all `round`
  methods][12641]

[11926]: https://github.com/enso-org/enso/pull/11926
[12031]: https://github.com/enso-org/enso/pull/12031
[12071]: https://github.com/enso-org/enso/pull/12071
[12073]: https://github.com/enso-org/enso/pull/12073
[12092]: https://github.com/enso-org/enso/pull/12092
[12163]: https://github.com/enso-org/enso/pull/12163
[12231]: https://github.com/enso-org/enso/pull/12231
[12206]: https://github.com/enso-org/enso/pull/12206
[12251]: https://github.com/enso-org/enso/pull/12251
[12247]: https://github.com/enso-org/enso/pull/12247
[12300]: https://github.com/enso-org/enso/pull/12300
[12297]: https://github.com/enso-org/enso/pull/12297
[12320]: https://github.com/enso-org/enso/pull/12320
[12331]: https://github.com/enso-org/enso/pull/12331
[12367]: https://github.com/enso-org/enso/pull/12367
[12345]: https://github.com/enso-org/enso/pull/12345
[12413]: https://github.com/enso-org/enso/pull/12413
[12492]: https://github.com/enso-org/enso/pull/12492
[12574]: https://github.com/enso-org/enso/pull/12574
[12590]: https://github.com/enso-org/enso/pull/12590
[12626]: https://github.com/enso-org/enso/pull/12626
[12663]: https://github.com/enso-org/enso/pull/12663
[12671]: https://github.com/enso-org/enso/pull/12671
[12641]: https://github.com/enso-org/enso/pull/12641

#### Enso Language & Runtime

- [Promote broken values instead of ignoring them][11777].
- [Intersection types & type checks][11600]
- A constructor or type definition with a single inline argument definition was
  previously allowed to use spaces in the argument definition without
  parentheses. [This is now a syntax error.][11856]
- [Native libraries of projects can be added to `polyglot/lib` directory][11874]
- [Prefer module methods over `Any` instance ones][12048]
- [Keep intersection type's self when dispatching Any instance methods][12170]
- [Types without constructors can be public][12052]
- Symetric, transitive and reflexive [equality for intersection types][11897]
- [IR definitions are generated by an annotation processor][11770]
- [Use fn... to reference any module function][12128]
- [Improve error message for mismatched named argument application][12238]
- [Registering a value as multiple managed resources is now an error.][12395]
- [An operator block now applies to the whole preceding expression][12505],
  rather than the last term on the line.

[11777]: https://github.com/enso-org/enso/pull/11777
[11600]: https://github.com/enso-org/enso/pull/11600
[11856]: https://github.com/enso-org/enso/pull/11856
[11874]: https://github.com/enso-org/enso/pull/11874
[12048]: https://github.com/enso-org/enso/pull/12048
[12170]: https://github.com/enso-org/enso/pull/12170
[12052]: https://github.com/enso-org/enso/pull/12052
[11897]: https://github.com/enso-org/enso/pull/11897
[11770]: https://github.com/enso-org/enso/pull/11770
[12128]: https://github.com/enso-org/enso/pull/12128
[12238]: https://github.com/enso-org/enso/pull/12238
[12395]: https://github.com/enso-org/enso/pull/12395
[12505]: https://github.com/enso-org/enso/pull/12505

# Enso 2024.5

#### Enso IDE

- [Rows and Columns may be now removed in Table Input Widget][11151]. The option
  is available in right-click context menu.
- [Rows and Columns may be now reordered by dragging in Table Input
  Widget][11271]
- [Copying and pasting in Table Editor Widget now works properly][11332]
- [Fix invisible selection in Table Input Widget][11358]
- [Enable cloud file browser in local projects][11383]
- [Changed the way of adding new column in Table Input Widget][11388]. The
  "virtual column" is replaced with an explicit (+) button.
- [New dropdown-based component menu][11398].
- [Methods defined on Standard.Base.Any type are now visible on all
  components][11451].
- [Undo/redo buttons in the top bar][11433].
- [Size of Table Input Widget is preserved and restored after project
  re-opening][11435]
- [Added application version to the title bar.][11446]
- [Added "open grouped components" action to the context menu.][11447]
- [Table Input Widget has now a limit of 256 cells.][11448]
- [Added an error message screen displayed when viewing a deleted
  component.][11452]
- [New documentation editor provides improved Markdown editing experience, and
  paves the way for new documentation features.][11469]
- [You can now add images to documentation panel][11547] by pasting them from
  clipboard or by drag'n'dropping image files.
- ["Write" button in component menu allows to evaluate it separately from the
  rest of the workflow][11523].
- [The documentation editor can now display tables][11564]
- [The documentation editor supports the Markdown URL syntax, and uses it to
  render pasted URLs as links][11597]
- [Table Input Widget is now matched for Table.input method instead of
  Table.new. Values must be string literals, and their content is parsed to the
  suitable type][11612].
- [Added dedicated function signature viewer and editor in the right-side
  panel][11655].
- [Visualizations on components are slightly transparent when not
  focused][11582].
- [New design for vector-editing widget][11620]
- [The component menu can be opened by right-click; supports operations on
  multiple components; has a 'Copy Component' button][11690]
- [New design for vector-editing widget][11620].
- [Default values on widgets are displayed in italic][11666].
- [Fixed bug causing Table Visualization to show wrong data][11684].
- [Pasting tabular data now creates Table.input expressions][11695].
- [No halo is displayed around components when hovering][11715].
- [The hover area of the component output port extended twice its size][11715].
- [The documentation editor and comment documentation support opening links with
  a key pressed, or via a popup when editing][11753].
- [Fixed a rare bug where the component position wasn't persisted after closing
  project][11761]
- [In the table visualization and table widget, the table context menu can now
  be opened on OS X][11755].
- [Fix some UI elements drawing on top of visualization toolbar dropdown
  menus][11768].
- [Edges are now colored based on their source component.][11810]
- [Highlight missing required arguments][11803].
- [Arrows in some drop-down buttons are now clearly visible][11800]

[11151]: https://github.com/enso-org/enso/pull/11151
[11271]: https://github.com/enso-org/enso/pull/11271
[11332]: https://github.com/enso-org/enso/pull/11332
[11358]: https://github.com/enso-org/enso/pull/11358
[11383]: https://github.com/enso-org/enso/pull/11383
[11388]: https://github.com/enso-org/enso/pull/11388
[11398]: https://github.com/enso-org/enso/pull/11398
[11451]: https://github.com/enso-org/enso/pull/11451
[11433]: https://github.com/enso-org/enso/pull/11433
[11435]: https://github.com/enso-org/enso/pull/11435
[11446]: https://github.com/enso-org/enso/pull/11446
[11447]: https://github.com/enso-org/enso/pull/11447
[11448]: https://github.com/enso-org/enso/pull/11448
[11452]: https://github.com/enso-org/enso/pull/11452
[11469]: https://github.com/enso-org/enso/pull/11469
[11547]: https://github.com/enso-org/enso/pull/11547
[11523]: https://github.com/enso-org/enso/pull/11523
[11564]: https://github.com/enso-org/enso/pull/11564
[11582]: https://github.com/enso-org/enso/pull/11582
[11597]: https://github.com/enso-org/enso/pull/11597
[11612]: https://github.com/enso-org/enso/pull/11612
[11655]: https://github.com/enso-org/enso/pull/11655
[11582]: https://github.com/enso-org/enso/pull/11582
[11620]: https://github.com/enso-org/enso/pull/11620
[11666]: https://github.com/enso-org/enso/pull/11666
[11690]: https://github.com/enso-org/enso/pull/11690
[11684]: https://github.com/enso-org/enso/pull/11684
[11695]: https://github.com/enso-org/enso/pull/11695
[11715]: https://github.com/enso-org/enso/pull/11715
[11753]: https://github.com/enso-org/enso/pull/11753
[11755]: https://github.com/enso-org/enso/pull/11755
[11761]: https://github.com/enso-org/enso/pull/11761
[11768]: https://github.com/enso-org/enso/pull/11768
[11810]: https://github.com/enso-org/enso/pull/11810
[11803]: https://github.com/enso-org/enso/pull/11803
[11800]: https://github.com/enso-org/enso/pull/11800

#### Enso Standard Library

- [The `enso://~` path now resolves to user's home directory in the
  cloud.][11235]
- [The user may set description and labels of an Enso Cloud asset
  programmatically.][11255]
- [DB_Table may be saved as a Data Link.][11371]
- [Support for dates before 1900 in Excel and signed AWS requests.][11373]
- [Added `Data.read_many` that allows to read a list of files in a single
  operation.][11490]
- [Added `Table.input` allowing creation of typed tables from vectors of data,
  including auto parsing text columns.][11562]
- [Enhance Managed_Resource to allow implementation of in-memory caches][11577]
- [Added `add_group_number` to the in-memory database.[11818]
- [The reload button clears the HTTP cache.][11673]
- [SQL Server Support for Aggregate][11811]
- [Added `Download_Mode` parameter to `Data.download`.][12017]
- [Added `Table.geo_distance` to calculate the distance between two
  points.][12393]
- [The reload button clears the Enso Cloud request cache.][12526]
- [The reload button clears the AuthenticationProvider, EnsoSecretReader and
  AuditLog caches.][12541]

[11235]: https://github.com/enso-org/enso/pull/11235
[11255]: https://github.com/enso-org/enso/pull/11255
[11371]: https://github.com/enso-org/enso/pull/11371
[11373]: https://github.com/enso-org/enso/pull/11373
[11490]: https://github.com/enso-org/enso/pull/11490
[11562]: https://github.com/enso-org/enso/pull/11562
[11577]: https://github.com/enso-org/enso/pull/11577
[11818]: https://github.com/enso-org/enso/pull/11818
[11673]: https://github.com/enso-org/enso/pull/11673
[11811]: https://github.com/enso-org/enso/pull/11811
[12017]: https://github.com/enso-org/enso/pull/12017
[12393]: https://github.com/enso-org/enso/pull/12393
[12526]: https://github.com/enso-org/enso/pull/12526
[12541]: https://github.com/enso-org/enso/pull/12526

#### Enso Language & Runtime

- [Arguments in constructor definitions may now be on their own lines][11374]
- [The `:` type operator can now be chained][11671].

[11374]: https://github.com/enso-org/enso/pull/11374
[11671]: https://github.com/enso-org/enso/pull/11671

# Enso 2024.4

#### Enso IDE

- [Table Editor Widget][10774] displayed in `Table.new` component.
- [New design of Component Browser][10814] - the component list is under the
  input and shown only in the initial "component browsing" mode - in this mode
  the entire input is a filtering pattern (it is not interpreted as parts of
  code). After picking any suggestion with Tab or new button the mode is
  switched to "code editing", where visualization preview is displayed instead.
  Also the component browser help is now displayed in the right-side dock panel.
- [Drilldown for XML][10824]
- [Fixed issue where switching edited widget with <kbd>tab</kbd> key did not
  updated actual code][10857]
- [Added fullscreen modes to documentation editor and code editor][10876]
- [Fixed issue with node name assignment when uploading multiple files.][10979]
- [Cloud file browser inserts `enso:` paths][11001]
- [Fixed issue where drag'n'dropped files were not uploaded in cloud
  projects.][11014]
- [Fixed files associations not properly registered on Windows][11030]
- [Input components corresponding to function arguments are now
  displayed.][11165]
- [Fixed "rename project" button being broken after not changing project
  name][11103]
- [Numbers starting with dot (`.5`) are accepted in Numeric Widget][11108]
- [Add support for interacting with graph editor using touch devices.][11056]

[10774]: https://github.com/enso-org/enso/pull/10774
[10814]: https://github.com/enso-org/enso/pull/10814
[10824]: https://github.com/enso-org/enso/pull/10824
[10857]: https://github.com/enso-org/enso/pull/10857
[10876]: https://github.com/enso-org/enso/pull/10876
[10979]: https://github.com/enso-org/enso/pull/10979
[11001]: https://github.com/enso-org/enso/pull/11001
[11014]: https://github.com/enso-org/enso/pull/11014
[11030]: https://github.com/enso-org/enso/pull/11030
[11165]: https://github.com/enso-org/enso/pull/11165
[11103]: https://github.com/enso-org/enso/pull/11103
[11108]: https://github.com/enso-org/enso/pull/11108
[11056]: https://github.com/enso-org/enso/pull/11056

#### Enso Standard Library

- [Implemented in-memory and database mixed `Decimal` column
  comparisons.][10614]
- [Relative paths are now resolved relative to the project location, also in the
  Cloud.][10660]
- [Added Newline option to Text_Cleanse/Text_Replace.][10761]
- [Support for reading from Tableau Hyper files.][10733]
- [Mixed Decimal/Float arithmetic now throws an error; mixed comparisons now
  attach warnings.][10725]
- [Support for creating Atoms in expressions.][10820]
- [IO.print without new line][10858]
- [Add `Text.to_decimal`.][10874]
- [Added `floor`, `ceil`, `trunc` to the in-memory `Decimal` column.][10887]
- [Added vectorized .round to the in-memory `Decimal` column.][10912]
- [`select_into_database_table` no longer defaults the primary key to the first
  column.][11120]
- [Extend the range of `floor`, `ceil`, `trunc` to values outside the `Long`
  range.][11135]
- [Added `format` parameter to `Decimal.parse`.][11205]
- [Added `format` parameter to `Float.parse`.][11229]
- [Implemented a cache for HTTP data requests, as well as a per-file response
  size limit.][11342]
- [Overhauled Google Analytics APIs.][11484]

[10614]: https://github.com/enso-org/enso/pull/10614
[10660]: https://github.com/enso-org/enso/pull/10660
[10761]: https://github.com/enso-org/enso/pull/10761
[10733]: https://github.com/enso-org/enso/pull/10733
[10725]: https://github.com/enso-org/enso/pull/10725
[10820]: https://github.com/enso-org/enso/pull/10820
[10858]: https://github.com/enso-org/enso/pull/10858
[10874]: https://github.com/enso-org/enso/pull/10874
[10887]: https://github.com/enso-org/enso/pull/10887
[10912]: https://github.com/enso-org/enso/pull/10912
[11120]: https://github.com/enso-org/enso/pull/11120
[11135]: https://github.com/enso-org/enso/pull/11135
[11205]: https://github.com/enso-org/enso/pull/11205
[11229]: https://github.com/enso-org/enso/pull/11229
[11342]: https://github.com/enso-org/enso/pull/11342
[11484]: https://github.com/enso-org/enso/pull/11484

#### Enso Language & Runtime

- [Print out warnings associated with local variables][10842]

[10842]: https://github.com/enso-org/enso/pull/10842

# Enso 2024.3

#### Enso Language & Runtime

- [Enforce conversion method return type][10468]
- [Renaming launcher executable to ensoup][10535]
- [Space-precedence does not apply to value-level operators][10597]
- [Must specify `--repl` to enable debug server][10709]
- [Improved parser error reporting and performance][10734]

[10468]: https://github.com/enso-org/enso/pull/10468
[10535]: https://github.com/enso-org/enso/pull/10535
[10597]: https://github.com/enso-org/enso/pull/10597
[10709]: https://github.com/enso-org/enso/pull/10709
[10734]: https://github.com/enso-org/enso/pull/10734

#### Enso IDE

- ["Add node" button is not obscured by output port][10433]
- [Numeric Widget does not accept non-numeric input][10457]. This is to prevent
  node being completely altered by accidental code put to the widget.
- [Redesigned "record control" panel][10509]. Now it contains more intuitive
  "refresh" and "write all" buttons.
- [Warning messages do not obscure visualization buttons][10546].
- [Output component in collapsed function changed][10577]. It cannot be deleted
  anymore, except by directily editing the code.
- [Improved handling of spacing around rounded node widgets][10599], added
  support for widgets of arbitrary sizes.
- [Multiselect drop-down widget visuals are improved][10607].
- [Text displayed in monospace and whitespace rendered as symbols][10563].

[10433]: https://github.com/enso-org/enso/pull/10443
[10457]: https://github.com/enso-org/enso/pull/10457
[10509]: https://github.com/enso-org/enso/pull/10509
[10546]: https://github.com/enso-org/enso/pull/10546
[10577]: https://github.com/enso-org/enso/pull/10577
[10599]: https://github.com/enso-org/enso/pull/10599
[10607]: https://github.com/enso-org/enso/pull/10607
[10563]: https://github.com/enso-org/enso/pull/10563

#### Enso Standard Library

- [Renamed `Data.list_directory` to `Data.list`. Removed list support from read
  methods.][10434]
- [Renamed `Location.Start` to `Location.Left` and `Location.End` to
  `Location.Right`.][10445]
- [Renamed `Postgres_Details.Postgres` to `Postgres.Server`.][10466]
- [Remove `First` and `Last` from namespace, use auto-scoped.][10467]
- [Rename `Map` to `Dictionary` and `Set` to `Hashset`.][10474]
- [Compare two objects with `Ordering.compare` and define comparator with
  `Comparable.new`][10468]
- [Added `dec` construction function for creating `Decimal`s.][10517]
- [Added initial read support for SQLServer][10324]
- [Upgraded SQLite to version 3.46.1.][10911]

[10434]: https://github.com/enso-org/enso/pull/10434
[10445]: https://github.com/enso-org/enso/pull/10445
[10466]: https://github.com/enso-org/enso/pull/10466
[10467]: https://github.com/enso-org/enso/pull/10467
[10474]: https://github.com/enso-org/enso/pull/10474
[10517]: https://github.com/enso-org/enso/pull/10517
[10324]: https://github.com/enso-org/enso/pull/10324
[10911]: https://github.com/enso-org/enso/pull/10911

# Enso 2024.2

#### Enso IDE

- [Arrows navigation][10179] selected nodes may be moved around, or entire scene
  if no node is selected.
- [Added a limit for dropdown width][10198], implemented ellipsis and scrolling
  for long labels when hovered.
- [Copy-pasting multiple nodes][10194].
- The documentation editor has [formatting toolbars][10064].
- The documentation editor supports [rendering images][10205].
- [Project may be renamed in Project View][10243]
- [Fixed a bug where drop-down were not displayed for some arguments][10297].
  For example, `locale` parameter of `Equal_Ignore_Case` kind in join component.
- [Node previews][10310]: Node may be previewed by hovering output port while
  pressing <kbd>Ctrl</kbd> key (<kbd>Cmd</kbd> on macOS).
- [Google Sheets clipboard support][10327]: Create a Table component when cells
  are pasted from Google Sheets.
- [Fixed issue with two arrows being visible at once in drop-down
  widget.][10337]
- [Fixed issue where picking "<Numeric literal>" variant in some ports
  disallowed changing it again.][10337]
- [Added click through on table and vector visualisation][10340] clicking on
  index column will select row or value in seperate node
- [Copied table-viz range pastes as Table component][10352]
- [Added support for links in documentation panels][10353].
- [Added support for opening documentation in an external browser][10396].
- Added a [cloud file browser][10513].

[10064]: https://github.com/enso-org/enso/pull/10064
[10179]: https://github.com/enso-org/enso/pull/10179
[10194]: https://github.com/enso-org/enso/pull/10194
[10198]: https://github.com/enso-org/enso/pull/10198
[10205]: https://github.com/enso-org/enso/pull/10205
[10243]: https://github.com/enso-org/enso/pull/10243
[10297]: https://github.com/enso-org/enso/pull/10297
[10310]: https://github.com/enso-org/enso/pull/10310
[10327]: https://github.com/enso-org/enso/pull/10327
[10337]: https://github.com/enso-org/enso/pull/10337
[10340]: https://github.com/enso-org/enso/pull/10340
[10352]: https://github.com/enso-org/enso/pull/10352
[10353]: https://github.com/enso-org/enso/pull/10353
[10396]: https://github.com/enso-org/enso/pull/10396
[10513]: https://github.com/enso-org/enso/pull/10513

#### Enso Language & Runtime

- Support for [explicit --jvm option][10374] when launching `enso` CLI

[10374]: https://github.com/enso-org/enso/pull/10374

#### Enso Standard Library

- [Added Statistic.Product][10122]
- [Added Encoding.Default that tries to detect UTF-8 or UTF-16 encoding based on
  BOM][10130]
- [Added `Decimal` column to the in-memory database, with some arithmetic
  operations.][9950]
- [Implemented `.cast` to and from `Decimal` columns for the in-memory
  database.][10206]
- [Implemented fallback to Windows-1252 encoding for `Encoding.Default`.][10190]
- [Added Table.duplicates component][10323]
- [Renamed `Table.order_by` to `Table.sort`][10372]
- [Implemented `Decimal` support for Postgres backend.][10216]

[debug-shortcuts]:

[9950]: https://github.com/enso-org/enso/pull/9950
[10122]: https://github.com/enso-org/enso/pull/10122
[10130]: https://github.com/enso-org/enso/pull/10130
[10206]: https://github.com/enso-org/enso/pull/10206
[10190]: https://github.com/enso-org/enso/pull/10190
[10323]: https://github.com/enso-org/enso/pull/10323
[10372]: https://github.com/enso-org/enso/pull/10372
[10216]: https://github.com/enso-org/enso/pull/10216

<br/>![Release Notes](/docs/assets/tags/release_notes.svg)

#### Anonymous Data Collection

Please note that this release collects anonymous usage data which will be used
to improve Enso and prepare it for a stable release. We will switch to opt-in
data collection in stable version releases. The usage data will not contain your
code (expressions above nodes), however, reported errors may contain brief
snippets of out of context code that specifically leads to the error, like "the
method 'foo' does not exist on Number". The following data will be collected:

- Session length.
- Project management events (project open, close, rename).
- Errors (IDE crashes, Project Manager errors, Language Server errors, Compiler
  errors).
