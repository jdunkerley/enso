# A merge that drops text says so

Status: design (#1079), third version, after the council's second review.
Decided there: option A, tell the user when a merge drops text, and offer it
back. Built after #1078, #1097 and the fix of #1101.

## Why

When a file changes on disk while an edit in the IDE is on its way, the two are
merged field by field. Where both changed one field, one side's text is not in
the result, and nobody is told.

**The case begins to exist with the fix of #1101.** Today a change on disk does
not reach a project that is open: the Language Server answers `file/read` from
its own buffer, with the old text. The prototype below has the file as it will
be read then. Before that fix there is only the rare edit that the Language
Server refuses: the session opens the file again, and takes the text it gets for
a change of the file.

**In the app this is the only way to meet it.** The app has one window and runs
once. Every GUI has its own session on the ydoc server, and so its own Yjs
document. An external editor, git and a GUI elsewhere all arrive as a change of
the file. So there are always two sides: one GUI, and the server that brings in
the file.

**Two browser tabs on the development server are an exception, by mistake.**
`y-websocket` passes every update to the other tabs of the same origin, under a
key without the session (`attachProvider`,
`app/gui/src/project-view/util/crdt.ts`). A project that is open in both has one
address, so their documents become one. Tried with two providers: each tab then
takes the other's session for a new one of its own and starts to rebuild its
stores, both have the module document of one session, and what one tab types
reaches the other without going to that tab's server. #1078 keeps such a tree
sound, but does not see to it that such an edit is saved. The build switches
this off (`disableBc: true`, with a test). It can also go in before, by itself.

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
**a copy of the module's document from before that change**. The GUI's edits are
applied to the copy as well: those that were already waiting while the file was
read, and those that arrive later. The copy shows what the GUI meant, also when
the edit arrives late.

It has to be given **the messages as they came in**, not the updates that the
shared document reports. Yjs has thrown away the content of the losing side by
then (tried: the copy ends up with no value at all).

For each edit there are four texts: the copy before and after it, and the module
before and after it. The first two are what the GUI did, the third is what the
file has, the fourth is the result. **A line that should be in the result and is
not was left out.** That is a line that either side added or changed, or that
neither removed.

- Lines are compared without spaces, so operators, brackets and the order of
  arguments count. If both changed one line and the result has both changes,
  nothing was left out.
- A line that its author has changed or taken back since does not count. A line
  is always shown as its author wrote it.

**When the GUI has the file's change.** What it does after that is done knowing
the change, and does not count as a loss. So it must be known which edits came
before.

- The server numbers the changes of a module's file and announces each over
  `ydoc:control`, with the state that the module has after it. The GUI answers
  with the number once it has that state, and with the state of its own document
  then.
- The answer can overtake edits, as the module has a socket of its own. The
  server therefore waits until its document covers the state in the answer
  (`moduleStateCovers`, as `flush` does). The edits up to there were made before
  the answer. The copy is then given that change of the file too, and is dropped
  when no change is left.
- The answer names the module's document, whose id is new in every session. One
  for another session, or for a number that is not open, is ignored.
- Until the answer is there, a loss is **sure** only for the edits that were
  already waiting when the file was read. If there is no answer after 30
  seconds, the copy goes, and the other losses are written to the log and not
  shown. A GUI that does not answer is frozen or not connected, and a false
  message is worse than none.

**The message waits, the edits do not.** The server sends what was left out and
is sure once nothing has arrived for one second, and after five seconds at the
latest. Lines that are back by then are not sent.

**The check is no part of saving.** An edit is passed on and written as today;
the server only keeps the message and the two texts. The check runs afterwards,
in two pieces for each edit (apply and print the copy; compare), each a task of
its own. None is started while a flush is under way. So a flush waits for one
piece at most, which took up to 0.6 of its 4 seconds for a method of 1,500
lines. Above 1,500 lines there is no copy: only the edits already waiting are
checked, against the text of the shared document from before the change.

Edits by MCP, in the graph and in the code editor, undo and redo all reach the
server in the same way, and are treated alike. An agent is not told; the user
is.

### Why not in each client

The first version of this design had every client look for its own losses, with
a list of the lines that each one removed. That needs a second map in the
document, rules for clearing it, and guesses where equal lines are concerned.
The copy needs none of this.

## Measured

A prototype with one GUI and one server: 700 sequences of three rounds of random
edits, undo, redo and changes of the file, delivered late and in between one
another. Every word was unlike any other, so that what is missing is known
without the rule.

|                                              | Edits already waiting only | With the copy |
| -------------------------------------------- | -------------------------- | ------------- |
| Words lost that a message names              | 694 of 956 (73%)           | 941 (98%)     |
| Messages in the 751 rounds without collision | 0                          | 0             |

- These are results of one prototype on made-up edits, not a promise: a message
  without a collision may still happen.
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

An edit with no recent change of the file costs nothing. The copy is made as the
file is read again, which saving waits for anyway, and makes that longer. The
prototype did not have the order of work described above, nor the numbered
answers.

## Limits

- Two edits of the GUI itself, one of which waited for something, are not
  checked.
- If the project is closed before the message, there is none; the server logs
  what was left out.
- For a module of more than 1,500 lines, an edit that arrives late is not
  checked.
- Positions, colours and visualizations are not covered.
- Lines that one side moves to another block while the other side changes that
  block can be lost with it (#1097). They are named, but can seldom be put back.

## Tests

- **The rule,** as a function of the four texts: a line added, changed and
  removed by either side, both in one line, equal lines, brackets, operators and
  the order of arguments, a line changed only in its indentation.
- **The server,** with the stand-in for the Language Server: typing between two
  updates; steady updates (a message after five seconds); an edit that arrives
  late; an answer that overtakes an edit, that never comes, and that is of an
  earlier session or number; an edit that was waiting while the file was read; a
  second change of the file before the first has arrived; a flush during the
  checks, with its time; a module above the limit; undo and redo; an edit by
  MCP; a reformat and a pull of 300 lines (one message).
- **Random rounds** as in the prototype, with fixed seeds: both the losses that
  are missed and the messages without a loss are counted, and have a limit. For
  messages without a collision it is what is measured with these seeds, which
  should be none.
- **Two providers of one address** do not share a document.
- **Put it back:** each condition by itself, a change between the message and
  the click, one undo step.
- **Playwright:** the toast with one line and with many, with and without Put it
  back, and both parts at once. Screenshots for the PR.

## Size

About 450 lines without the tests: the rule, the copy, the order of work and the
wait in `ydoc-server`, three messages on `ydoc:control`, and a toast. One PR.
