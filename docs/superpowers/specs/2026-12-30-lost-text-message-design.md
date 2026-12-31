# A merge that drops text says so

Status: fourth version (#1079). The first three planned a message for text that
a merge had dropped. Since #1112 the merge drops none, so that is not built.
What is built instead is below: the first part with this version, the second and
the third next, as one feature.

## What #1112 made unnecessary

When a file changes on disk while an edit in the IDE is on its way, Yjs merges
the two field by field, and one side's text was gone. #1112 merges them as text:
every line that either side added is kept, and one goes only if a side removed
it. The ydoc server follows the module as the GUI has it for that (`GuiState`),
which is the copy that this design had planned for finding what was lost.

So these parts of the design are not built: the rule that finds lost lines, the
message for them, and "Put it back". On #1112's random test (150 runs of each of
ten profiles) the message would have had at most 10 runs in 150 to speak of, and
most of these were not a dropped line but a garbled one.

**Browser tabs** on the development server shared a document by mistake. #1121
has ended that.

## 1. The GUI says which changes it has (#1117)

**What went wrong.** The server had to work out from each edit whether the
person had seen a change already. A key typed in a line just after the server's
correction of that line does not show it. The line was then merged a second
time: `g17 = 17` and one more key became `g17 = 17` and `g17 = 1 +`.

**What is built** (Note [The GUI Says Which Changes It Has],
`ydoc-shared/src/changesSeen.ts`):

- The server numbers its changes of a module, and the GUI answers each. Both are
  in the module's Yjs document, not on `ydoc:control` as planned: there an
  answer could overtake an edit, and would have to wait for `moduleStateCovers`.
  In the document it comes in the order of the edits by itself, and a document
  is new in every session.
- An answer also has what the GUI had before the change. After a lost connection
  all that the server missed comes as one update, and this takes it apart. For
  that the GUI's document forgets nothing for 10 seconds after a change.
- A line that the person adds above one that the file changed stays above it.
  The merge put it below, in the server and in the Language Server, and the next
  key in that line then made a second version of it.
- There is no time limit any more. The guess and its limit are left for a client
  that has never answered.

**Limits.** With two GUIs in one session the server guesses, as before; every
GUI has a session of its own. An edit that the GUI began before a change and
applied after it (one that waited for something) is taken for one made with the
change.

## 2. A message when an edit stays refused

If the Language Server refuses an edit three times in a row, the edit stays in
the GUI and is not in the file. Until now only the log says so.

- A warning toast, like `FileChangedToast`, one for each project: "Your last
  changes to Main.enso are not saved.", with the lines that are not in the file:
  at most three, then "and 12 more".
- **[Copy]** takes them all.
- It goes away by itself once the edit is in the file. The server tries again at
  the next edit, a change of the file, a save of a version and the end of the
  session.

It is built together with part 3, in a PR of its own.

## 3. A message when both sides changed the same line

Both versions are in the code then, one below the other, and nobody is told. The
owner wants a short message for it.

- It names the file and the function or node. A click goes to the place: the
  line in the code editor, or the node.
- It comes only when both versions really stay as two lines, not for lines that
  both sides added, nor for metadata.
- One message for one outside change, however many lines. It goes away by itself
  once neither pair of lines is there any more, or when it is closed.
- The Language Server merges the edits that it had already, and the ydoc server
  the others. Both report it.
