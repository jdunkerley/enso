# Deleting an output or an input node (#1183, step 2)

Step 1 (#1207) made Delete say why it does nothing on these nodes. This is the
design for really deleting them.

## For the owner: four questions

**1. What does a function return once its output node is deleted?** Recommended:
only that line goes, so the function returns whatever its new last line gives,
which after an assignment is `Nothing`. Alternative: return the component above.

```
f a =              f a =
    r = a + 1          r = a + 1
    s = r * 2   →      s = r * 2      # recommended: returns Nothing
    r                                 # alternative: a last line `s`
```

**2. An input that the body uses.** Recommended: delete it and leave its uses
empty, as deleting a component does. Alternative: refuse until nothing uses it.

```
f a b =            f a =
    x = a + b   →      x = a + _      # `_` makes this a function, as today
    x                  x              # when a connected component is deleted
```

**3. A use of the function that cannot be rewritten safely.** Recommended:
refuse the whole input deletion and name the line. Alternative: update what can
be updated and warn about the rest.

```
y = Main.f 1 2              →  y = Main.f 1          # plain call: rewritten
z = values.map Main.f       →  refused: "line `z = …` passes `f` on"
```

**4. Giving a result back.** With its output node gone, nothing in the graph can
make a method return something again (only undo or the code editor).
Recommended: add "Use as output" to a component's menu. Alternative: leave it.

```
    s = r * 2   →      s = r * 2
                       s              # written by "Use as output" on `s`
```

## A bug to fix whichever way you answer

Deleting the component that a function returns writes `_` as its result today
(tried in the Playwright mock): `r = 42 + a` / `r` becomes `_`, so the function
silently returns a function. The name's line must go with the component, as a
function frame already does (`deleteReturnedName`).

## Output node

The output node is the last line of the method when that line is not an
assignment. So nothing can follow it.

| Case                                | Recommendation                                  | Alternative                 |
| ----------------------------------- | ----------------------------------------------- | --------------------------- |
| It is a name (`r`)                  | Delete the line; component `r` stays            | Question 1                  |
| It is an expression (`a + b`)       | Delete it, computation and all: it was selected | Keep it as `out = a + b`    |
| The line above is a bare expression | It becomes the output, and the graph shows that | Give it a name so it is not |
| The body would be empty             | Write the first input, else `Nothing` (frames)  | Refuse                      |
| A declared return type              | Leave it; the engine reports the mismatch       | Remove it                   |
| `main`                              | Same rules; it usually has no output node       | Refuse in `main`            |

Callers get `Nothing` (or the new last value). Nothing in them is rewritten and
no dialog is shown: undo is one press.

A function frame (lambda) has no output or input node: what it returns is the
edge into `return`, and deleting that value already removes the line. Deleting a
frame's parameter is not part of this design.

## Input node

An input node is an argument in the function's definition. `self` can never be
deleted.

- **Definition:** the argument goes with its type and default. In a separate
  signature line (`f : A -> B -> C`) the matching part goes; if the parts do not
  count as arguments plus one, refuse. Alternative: drop the signature line.
- **Body:** question 2. A later argument's default that uses it is a use too.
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
