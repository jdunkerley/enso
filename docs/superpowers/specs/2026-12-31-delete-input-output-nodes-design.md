# Deleting an output or an input node (#1183, step 2)

Step 1 (#1207) made Delete say why it does nothing on these nodes. This is the
design for really deleting them.

## The owner's answers

1. **A deleted output returns `Nothing`.** Whatever was left as the last line,
   the function returns `Nothing` afterwards.
2. **An input that the body uses is deleted** and its uses are left `_`, as when
   a component is deleted.
3. **Open.** What to do with a use of the function that cannot be rewritten
   safely only matters for inputs, which come later. The recommendation is to
   refuse that input and name the line; the alternative, to rewrite what can be
   and warn.
4. **"Use as output" is added** to a component's menu, in a function other than
   `main` (decided after trying it: not on the main workflow).

A and B below are built; C to E wait.

```
f a =              f a =
    r = a + 1          r = a + 1
    s = r * 2   →      s = r * 2      # output deleted: returns Nothing
    r

    s = r * 2   →      s = r * 2
    r                  s              # "Use as output" on `s`
```

## A bug, fixed first

Deleting the component that a function returns wrote `_` as its result:
`r = 42 + a` / `r` became `_`, so the function silently returned a function. The
name's line now goes with the component, and the function returns `Nothing`.

## Output node

The output node is the last line of the method when that line is not an
assignment. So nothing can follow it. Deleting it (or the component it names):

| Case                                | What happens                                      |
| ----------------------------------- | ------------------------------------------------- |
| It is a name (`r`)                  | The line goes; component `r` stays                |
| It is an expression (`a + b`)       | It goes, computation and all: it was selected     |
| The line above is a bare expression | It gets a name, so that it is not the result      |
| The body would be empty             | `Nothing` is written (a frame keeps its own rule) |
| It is a written `Nothing`           | Nothing is deleted, and a message says so         |
| A declared return type              | Left; the engine reports the mismatch             |
| `main`                              | The same rules                                    |

`main` emptied by deleting components, with no output to begin with, is left
empty, as selecting everything and pressing Delete always did. Each case is one
edit, so one undo step. Nothing in the callers is rewritten.

**Use as output** writes the component's name as the last line, naming the
component first if it has no name. An output that only names a value gives way;
one that computes something keeps its computation under a name. It is disabled
on the component that is the output. It is offered only while the graph shown is
a function other than the project's `main`, and not inside a function frame,
where the value is dropped on `return`. So in `main` a deleted output comes back
only by undo or in the code editor.

## Input node

An input node is an argument in the function's definition. `self` can never be
deleted.

- **Definition:** the argument goes with its type and default. In a separate
  signature line (`f : A -> B -> C`) the matching part goes; if the parts do not
  count as arguments plus one, refuse. Alternative: drop the signature line.
- **Body:** its uses are left `_` (answer 2). A later argument's default that
  uses it is a use too.
- **Doc comment:** remove its entry from the front matter's `arguments:`, leave
  the prose. Alternative: leave both.
- **Signature editor:** the documentation panel can already remove an argument,
  with no checks at all. It should call the same operation as the graph.

### Calls

Only the parser can find them. The language server has no "find references", the
suggestion database records none, and the engine reports calls only for what it
has run. In `Main.enso`, look for `Main.f`, `local.<Project>.Main.f`, `self.f`
and a bare `f` that nothing local binds.

- **Rewritten:** a call whose arguments are written on it. `name=` for the input
  is removed; a positional argument is matched as the widgets match it
  (`callArgumentMatching`). Arguments not given stay not given.
- **Refused (question 3):** `f` handed on without arguments (`map`, a variable),
  arguments through `<|`, `|>` or `_`, and a partial call that does not yet give
  this input, since its later arguments would move.

### Other files

The IDE opens, edits and undoes `Main.enso` only. The language server holds the
project's other `.enso` files, but writing them could not be undone from the
IDE. So: never write them, and when the project has any, say "Calls in other
files are not changed." Alternative: search their text for the name and refuse
(medium).

## Undo

One edit of `Main.enso`, so one undo step, covering the definition, the body and
the calls. Undo is per file; one step across files is not possible today, which
is why other files are never written.

## Mixed selections and messages

Components, then inputs' uses, then the output line, all in one edit. A refused
input does not stop the rest, and stays selected.

- Only the output built: the output message of step 1 goes; "The input node
  can't be deleted." stays.
- Inputs built: a message only when refused, naming why ("`self` can't be
  deleted", "`b` can't be deleted: line `z = …` passes `f` on").
- The menu entry is enabled for every node that may be deletable.

## What exists to reuse

| Feature                | What it does                                                            | Take from it                 |
| ---------------------- | ----------------------------------------------------------------------- | ---------------------------- |
| Rename a function      | Client-side, one edit, `Main.enso` only; every identifier of that name  | One edit; but check bindings |
| Rename an argument     | Body and defaults only; calls with `name=` are **not** updated          | Nothing; a gap of its own    |
| Add an argument        | Signature editor; calls are left alone                                  | -                            |
| Collapse into function | Output is `x = …` plus a last line `x`; calls written `Main.f a b`      | The same shapes to undo      |
| Delete a component     | Uses are emptied through their widgets                                  | Body uses of an input        |
| Function frames        | The returned name goes with its value; an emptied body passes its input | Both rules                   |

## Parts and size

| Part | What                                                            | Size   | Needs |
| ---- | --------------------------------------------------------------- | ------ | ----- |
| A    | Delete the output node, fix the `_` bug, messages               | Small  |       |
| B    | "Use as output" on a component (question 4)                     | Small  | A     |
| C    | Delete an input that nothing calls: definition, body, signature | Medium |       |
| D    | Rewrite calls in `Main.enso`, with the refusals                 | Large  | C     |
| E    | Say that other files are not changed                            | Small  | C     |

"Only the output for now" is A, or A and B. C is safe alone only because it
refuses as soon as anything refers to the function; D lifts that.
