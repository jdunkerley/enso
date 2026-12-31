//! Checks that the parser does not panic on any text, and that its tree always has the whole text:
//! a user who types goes through many texts that are no program.
//!
//! The texts are the same in every run. To look further, give a number of texts and a seed:
//!
//! ```bash
//! RANDOM_EDITS=5000000 SEED=1 CARGO_PROFILE_TEST_OPT_LEVEL=2 \
//!   cargo test -p enso-parser-debug --test random_edits
//! ```

use enso_parser::Parser;
use enso_parser::serialization::deserialize_tree;
use enso_parser::serialization::serialize_tree;
use std::panic;
use std::panic::AssertUnwindSafe;

const DEFAULT_TEXTS: usize = 8_000;

/// What the edits start from. An edit takes some of its lines.
const PROGRAM: &str = r#"private

polyglot java import java.lang.Long
from Standard.Base import all
from project.Data.Table import Table, Column as My_Column
import Standard.Base.Errors.Common.Type_Error
export project.Main.main

## PRIVATE
   A type with `code` in its docs.

   > Example
     x = 1
type Shape a (b : Integer = 2)
    ## A constructor.
    Circle (radius : Decimal) colour:Text=(default_colour 1)
    private Square
        side : Decimal
        name

    area : Decimal
    area self = case self of
        Shape.Circle r _ -> 3.14 * r^2 # approximately
        Shape.Square s _ ->
            s * s
        _ -> Error.throw (Illegal_Argument.Error "No area" ..Default)

    @name (make_widget name)
    @Builtin_Method "Shape.scale"
    scale self (~factor : Integer | Decimal = -1) ... = @Tail_Call self.scale factor=(factor - 1)

foreign js add a b = """
    return a + b;

private main (args : Vector Text) -> Nothing =
    text = 'interpolated `args.length + 1` \u{1F600}\n' + "raw \"
    long = '''
        A line with `text`
          and another\t
    numbers = [1, 2.5, 0x1F, 1_000, -x]
    f = \x y -> x+y * 2
    g : Integer -> Integer
    g x = if x > 0 then x else
        g (-x)
    result = numbers
        . map (_ + 1)
        . filter (x-> x != 3 && f x 1 >= 2)
        |> g <| _.to_text
    table.join other on=["a", "b"]
        Join_Kind.Inner
        on_problems=..Ignore

    if result.is_empty then Nothing
    result
"#;

/// What an edit puts in.
#[rustfmt::skip]
const PIECES: &[&str] = &[
    "(", ")", "[", "]", "{", "}", "'", "\"", "`", "'''", "\"\"\"", "'''\n", "\"\"\"\n", "#", "##",
    "\n", "\r\n", "\r", "\n  ", "\n    ", "\n        ", " ", "  ", "\t", "\u{a0}",
    ":", " : ", "::", "=", " = ", "=x", "==", "->", " -> ", ".", "..", "...", "_", "-", " - ", "+",
    " + ", "*", "/", "%", "^", "&", "|", "|>", "<|", ">=", "!", "?", "$", "~", ",", ", ", ";", "\\",
    "@", "x@", "\\u", "\\x", "\\u{", "0x", "1", "1.", "1.5", "x", "x.", "Foo", "x y", "é", "…",
    "x=1", " x=1", "(x=1)", ":Integer", "if ", " then ", " else ", "case ", " of", "type ",
    "private ", "import ", "from ", "export ", "foreign js ", "polyglot java import ",
];

/// A small generator of numbers (xorshift), so that the texts do not depend on the version of a
/// library.
struct Random(u64);

impl Random {
    fn new(seed: u64) -> Self {
        Self((seed + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15))
    }

    fn below(&mut self, end: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % end as u64) as usize
    }

    fn piece(&mut self) -> &'static str {
        PIECES[self.below(PIECES.len())]
    }

    fn text(&mut self) -> String {
        let mut text = Vec::new();
        if self.below(3) == 0 {
            for _ in 0..1 + self.below(9) {
                text.extend(self.piece().chars());
            }
        } else {
            let lines: Vec<_> = PROGRAM.split_inclusive('\n').collect();
            let from = self.below(lines.len());
            let to = lines.len().min(from + 1 + self.below(12));
            text.extend(lines[from..to].iter().flat_map(|line| line.chars()));
        }
        for _ in 0..1 + self.below(4) {
            let at = self.below(text.len() + 1);
            let to = text.len().min(at + 1 + self.below(12));
            match self.below(6) {
                0 => text.truncate(at),
                1 => drop(text.drain(at..to)),
                2 => {
                    let copy = text[at..to].to_vec();
                    let place = self.below(text.len() + 1);
                    text.splice(place..place, copy);
                }
                _ => drop(text.splice(at..at, self.piece().chars())),
            }
        }
        text.into_iter().collect()
    }
}

fn is_parsed(parser: &Parser, code: &str) -> bool {
    panic::catch_unwind(AssertUnwindSafe(|| {
        for tree in [parser.parse_module(code), parser.parse_block(code)] {
            assert_eq!(tree.code(), code);
            deserialize_tree(&serialize_tree(&tree).unwrap()).unwrap();
        }
    }))
    .is_ok()
}

/// Leaves out what a text can do without and still not be parsed.
fn shrink(parser: &Parser, code: &str) -> String {
    let mut code: Vec<_> = code.chars().collect();
    let mut size = code.len();
    while size > 0 {
        let mut at = 0;
        while at < code.len() {
            let mut shorter = code.clone();
            shorter.drain(at..code.len().min(at + size));
            if is_parsed(parser, &shorter.iter().collect::<String>()) {
                at += size;
            } else {
                code = shorter;
            }
        }
        size /= 2;
    }
    code.into_iter().collect()
}

fn number_from_env(name: &str, default: usize) -> usize {
    std::env::var(name).map_or(default, |value| value.parse().unwrap())
}

#[test]
fn any_text_is_parsed() {
    let parser = Parser::new();
    assert!(is_parsed(&parser, PROGRAM));
    let texts = number_from_env("RANDOM_EDITS", DEFAULT_TEXTS);
    let mut random = Random::new(number_from_env("SEED", 0) as u64);
    let hook = panic::take_hook();
    panic::set_hook(Box::new(|_| {}));
    let mut failures: Vec<_> = (0..texts)
        .map(|_| random.text())
        .filter(|text| !is_parsed(&parser, text))
        .take(20)
        .map(|text| shrink(&parser, &text))
        .collect();
    panic::set_hook(hook);
    failures.sort_by_key(|text| text.len());
    failures.dedup();
    assert!(failures.is_empty(), "Not parsed: {failures:?}");
}
