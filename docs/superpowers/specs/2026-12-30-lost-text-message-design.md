# A merge that drops text says so

Status: design for review (#1079). Decided there: option A, tell the user when a
merge drops text, and offer it back. Built after #1078.

## Why

Two edits of one module at the same moment are merged field by field, and where
both changed one field, one side's text is not in the result. Nobody is told. It
can happen to two people in one method, and to one person whose file changes on
disk while an edit is on its way. #1078 keeps such a module printable; it does
not bring the text back.

## What the user sees

A toast, like the one that says a file changed while the project reconnected
(`FileChangedToast`). It is a warning, and stays until it is answered. There is
one for each project: later losses are added to it.

> **Main.enso was changed twice at the same moment.** This text of yours was
> left out:
>
> `x = foo 1 2`
>
> [Put it back] [Copy] [Dismiss]

- At most three lines are shown, in the code font, then "and 4 more lines".
- When the lost text came from the file, the second sentence is: "This change
  made outside Enso was left out:".
- **Put it back** writes the lines where they were. Lines added go after the
  line they followed. A changed line goes in place of the present one; as this
  takes the other side's change away, the toast first says so, shows that line,
  and asks again: [Replace it] [Keep it]. This is how `FileChangedToast` asks
  today.
- It is one step of the undo stack, made on the module as it is at that moment,
  and the usual "Restored 1 change" toast with its Undo follows. If the text is
  there already, the toast only closes.
- **Copy** puts all the lines on the clipboard. It is the only choice when there
  is no place left for them (the method was deleted).

## How a loss is noticed

**A line that I had just before the merge is gone after it, and no other client
says that it removed that line.**

- **Each client says which lines it removes.** With every edit, undo and redo
  that removes or changes lines, it writes those lines to a second map in the
  module's Yjs document, beside `nodes`, under a key of its own. The map is not
  on the undo stack and is not saved to the file.
- **Each client looks for its own losses.** It keeps the text from before the
  first update that arrives, waits until none has arrived for one second, and
  compares by line, spaces at the start left out. Lines that the user removed in
  that second do not count.
- **The ydoc server does the same for the file.** It is the client that brings
  in a change made on disk. It has no user, so it sends what was lost to the GUI
  over `ydoc:control`, the channel that `flush` uses.

This needs no clock, and does not depend on who wins. It also finds a line that
nobody touched, which a rule about "text that I typed" would not.

### Measured

A prototype of the rule, on 1,493 merges of two random edits of one small
method:

|                                              | Noticed    |
| -------------------------------------------- | ---------- |
| A word that one side typed is missing        | 245 of 245 |
| A line that neither side touched is missing  | 25 of 25   |
| Second edit made after the first one arrived | 0 of 1,490 |

There was a message in 437 of the merges (29%). These edits hit one method of a
few lines at the same instant, so this says nothing about how often users will
see it. In 178 cases a side got a message though no word was missing. The five
looked at were real losses too, such as brackets.

The last row of the table is 0 partly by design: the second edit names every
line it removes. The real test of false alarms is the one below with several
rounds.

With an earlier rule for noticing, on the same kind of merges, putting the text
back by lines gave every lost line in 413 of 441 cases (94%). In 71 it took away
a word the other side had typed, since both had changed one line. That is why
the toast asks again. Where the text cannot be put back, the toast says so and
Copy remains.

## When it stays quiet

- The other side removed or changed the line after it had it.
- Both changes of a line are in the merged line: all the words this side typed
  are in it.
- Both sides typed the same, or the line only moved or was indented.
- The user's own undo, and the repair of a merged tree (#1078).
- What the IDE writes itself (added imports), and everything that is not text:
  positions, colours, open frames.
- A session that is replaced: it has its own message.
- A version restored in the IDE: the project is closed first, so no edit is on
  its way.
- After a client was away for so long that the lists of removed lines are no
  longer complete. Each client keeps its last 200.

## Two clients

- Each user hears of their own lines. A line that neither touched is missed by
  both, and both are told. When one puts it back, the other's toast sees that it
  is there, and closes.
- Putting text back is an ordinary edit, made after the merge, so it causes no
  message on the other side. If both put back their version of one line at the
  same moment, one of them gets the message again. Nothing happens without a
  click, so there is no loop.
- An older client writes no list of removed lines, so its deletions would look
  like losses. Both ends come with the same IDE today; if that changes, the
  feature needs a version check.

## Not covered

- An edit made through MCP: the user gets the message, the agent does not.
- Lost positions, colours and visualizations.
- Preventing the loss (option B in #1079).

## To fix first

Deleting a line in a function's body makes the text sync give the method's block
the identity that the function's block had:

```
before:  7384 holds [r = xs.map i->, foo, last]   3705 holds [bar 2, d]
after:   3705 holds [r = xs.map i->, foo, last]   8947 holds [bar 2]
```

If another client changes the function's body at that moment, its list of lines
replaces the method's: the rest of the method is gone. In a run of 1,496 random
merges, 38 lost lines that nobody had touched, 28 of them more than one line.
The message would show this, but it should not happen. It is a bug of
`calculateCorrespondence`, probably small, and wants its own ticket.

## Tests

- **The rule,** as a function of texts and lists of removed lines: every case
  under "quiet", equal lines, a changed line, a deleted method.
- **Random edits of two and three clients,** in several rounds with undo, with
  fixed seeds: a missing word is always noticed by its author; edits made in
  turn never give a message.
- **The ydoc server,** with the stand-in for the Language Server of #1078: the
  file changes during an edit, with either side losing.
- **Put it back:** one undo step, a changed line asks first, text changed since,
  a place that is gone, a second click.
- **Playwright:** the toast with one line and with many, each button, and the
  file changed on disk by the mocked Language Server. Screenshots for the PR.

## Size

About 500 lines without the tests: the rule and the lists of removed lines in
`ydoc-shared`, the server's half, a toast beside `FileChangedToast`, and its
place in `openedProjects.ts`. One PR.

## Questions

1. **Wait one second before saying anything?** Shorter shows messages for text
   that a second update brings back; longer lets the user type on. Proposed: one
   second.
2. **Tell both users about a line that neither touched?** Proposed: yes. Either
   may be the only one looking.
3. **Say it for a change made outside Enso too?** The person who changed the
   file may not be at the screen. Proposed: yes, since that change is then gone
   from the file as well.
