# A merge that drops text says so

Status: design for review (#1079), second version. Decided there: option A, tell
the user when a merge drops text, and offer it back. Built after #1078 and
#1097.

## Why

When a file changes on disk while an edit in the IDE is on its way, the two are
merged field by field. Where both changed one field, one side's text is not in
the result, and nobody is told.

**This is the only way to meet it today.** Every GUI has its own session on the
ydoc server, and so its own Yjs document. A second window on the same project,
an external editor and git all arrive as a change of the file. So there are
always two sides: one GUI, and the server that brings in the file.

## What the user sees

A warning toast, like `FileChangedToast`. It stays until it is closed. There is
one for each project, and later losses are added to it.

> **Some changes to Main.enso were left out.** The file changed while you were
> editing. You can get this text back:
>
> `x = foo 1 2`
>
> [Put it back] [Copy]

- For a change that came from the file: "Some changes made to Main.enso outside
  Enso were left out:". One toast can have both parts.
- It shows at most three lines, then "and 297 more". Copy takes them all. A
  large pull is one message too.
- **[Put it back] is there only where it cannot harm:** all the lines were
  added, not changed, and the line before and the line after them (or the start
  or end of the block) are both there, next to each other, and occur once. This
  is checked again at the click; if it no longer holds, the button goes and Copy
  stays. It is one undo step.
- **Everything else is Copy alone.** In the prototype that is most of them: all
  the lines could be put back in 77 of 597 messages (13%).

## How a loss is noticed

Only the ydoc server looks: it sees both sides. When the file changes, it keeps
**a copy of the module's document from before that change**. An edit from the
GUI that arrives then is applied to the copy as well. The copy shows what the
GUI meant, also when the edit arrives late.

For each such edit there are four texts: the copy before and after the edit, and
the module before and after it. The first two are what the GUI did, the third is
what the file has, the fourth is the result. **A line that should be in the
result and is not was left out.** That is a line that either side added or
changed, or that neither removed.

- Lines are compared without spaces, so operators, brackets and the order of
  arguments count. If both changed one line and the result has both changes,
  nothing was left out.
- A line that its author has changed or taken back since does not count. A line
  is always shown as its author wrote it.
- **The GUI says when it has the file's change,** over `ydoc:control`, with the
  state of its document (as `flush` does). What it did after that was done
  knowing the change, and is never a loss. The copy is dropped then, or after 30
  seconds without an answer.
- **The message waits, the check does not.** Every edit is checked as it
  arrives. The server sends what was left out once nothing has arrived for one
  second, and after five seconds at the latest. Lines that are back by then are
  not sent.

Edits by MCP, in the graph and in the code editor, undo and redo all reach the
server in the same way, and are treated alike. An agent is not told; the user
is.

### Why not in each client

The first version of this design had every client look for its own losses, with
a list of the lines that each one removed. That needs a second map in the
document, rules for clearing it, and guesses where equal lines are concerned.
The copy needs none of this. If two GUIs ever share a document, the server can
keep a copy for each of them.

## Measured

A prototype with one GUI and one server: 700 sequences of three rounds of random
edits, undo, redo and changes of the file, delivered late and in between one
another. Every word was unlike any other, so that what is missing is known
without the rule.

|                                              | Edits already waiting only | With the copy |
| -------------------------------------------- | -------------------------- | ------------- |
| Words lost that a message names              | 694 of 956 (73%)           | 941 (98%)     |
| Messages in the 751 rounds without collision | 0                          | 0             |

- **A GUI edit that arrives late** is the difference between the two columns:
  without the copy the server cannot see it.
- **Without the GUI's answer** ("I have the file's change") the server has only
  Yjs to go by. That gave 12 messages in rounds without a collision, so the
  answer is needed.
- Why the other 15 words are not named was not looked into.
- In 207 cases there was a message though no word was lost. In the 12 of these
  looked at, in an earlier run, something had been left out each time: brackets,
  an operator, an argument.
- The edits all hit one small method, so the numbers do not say how often a user
  will see this.

**Cost,** on the server only, and only from a change of the file until the GUI
has it:

|                       | 100 lines   | 1,500 lines  |
| --------------------- | ----------- | ------------ |
| Making the copy       | under 0.1 s | 0.6 to 1.1 s |
| More work for an edit | 30 ms       | about 1 s    |
| Size of the copy      | 0.5 MB      | 7 MB         |

An edit with no recent change of the file costs nothing. For a very long method
the check can come after the edit was passed on, so that saving does not wait
for it.

## Limits

- Two edits of the GUI itself, one of which waited for something, are not
  checked.
- If the project is closed within the second, there is no message; the server
  logs what was left out.
- Positions, colours and visualizations are not covered.
- Lines that one side moves to another block while the other side changes that
  block can be lost with it (#1097). They are named, but can seldom be put back.

## Tests

- **The rule,** as a function of the four texts: a line added, changed and
  removed by either side, both in one line, equal lines, brackets, operators and
  the order of arguments, a line changed only in its indentation.
- **The server,** with the stand-in for the Language Server: typing between two
  updates; steady updates (a message after five seconds); an edit that arrives
  late; an answer that never comes; a second change of the file before the first
  has arrived; undo and redo; an edit by MCP; a reformat and a pull of 300 lines
  (one message).
- **Random rounds** as in the prototype, with fixed seeds: both the losses that
  are missed and the messages without a loss are counted, and have a limit; no
  message without a collision.
- **Put it back:** each condition by itself, a change between the message and
  the click, one undo step.
- **Playwright:** the toast with one line and with many, with and without Put it
  back, and both parts at once. Screenshots for the PR.

## Size

About 350 lines without the tests: the rule, the copy and the wait in
`ydoc-server`, two messages on `ydoc:control`, and a toast. One PR.
