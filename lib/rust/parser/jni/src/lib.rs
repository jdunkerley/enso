//! Java interface to [`enso_parser`].

// === Non-Standard Linter Configuration ===
#![allow(clippy::option_map_unit_fn)]
#![allow(clippy::precedence)]
#![allow(dead_code)]
#![deny(unconditional_recursion)]
#![warn(missing_docs)]
#![warn(trivial_casts)]
#![warn(unused_qualifications)]

use enso_prelude::*;

use enso_parser::Parser;
use enso_parser::syntax::Tree;
use jni::JNIEnv;
use jni::objects::JByteBuffer;
use jni::objects::JClass;
use jni::sys::jboolean;
use jni::sys::jint;
use jni::sys::jobject;
use jni::sys::jstring;
use std::panic;

// ======================
// === Java Interface ===
// ======================

static DIRECT_ALLOCATED: &str = "Internal Error: ByteBuffer must be direct-allocated.";
static FAILED_SERIALIZE_AST: &str = "Failed to serialize AST to binary format.";

/// Parse the input as a module. Returns a serialized representation of the parse tree.
///
/// # Safety
///
/// The state MUST be a value returned by `allocState` that has not been passed to `freeState`.
/// The input buffer contents MUST be valid UTF-8.
/// The contents of the returned buffer MUST not be accessed after another call to `parseInput`, or
/// a call to `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_parseModule(
    env: JNIEnv,
    class: JClass,
    state: u64,
    input: JByteBuffer,
) -> jobject {
    parse(env, class, state, input, Parser::parse_module)
}

/// Parse the input as a block. Returns a serialized representation of the parse tree.
///
/// # Safety
///
/// The state MUST be a value returned by `allocState` that has not been passed to `freeState`.
/// The input buffer contents MUST be valid UTF-8.
/// The contents of the returned buffer MUST not be accessed after another call to `parseInput`, or
/// a call to `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_parseBlock(
    env: JNIEnv,
    class: JClass,
    state: u64,
    input: JByteBuffer,
) -> jobject {
    parse(env, class, state, input, Parser::parse_block)
}

#[allow(unsafe_code)]
fn parse(
    mut env: JNIEnv,
    _class: JClass,
    state: u64,
    input: JByteBuffer,
    parse: for<'s> fn(&Parser, &'s str) -> Tree<'s>,
) -> jobject {
    let state = unsafe { &mut *(state as usize as *mut State) };
    let input = unsafe { decode_utf8_buffer(&env, &input) };
    let mut code = input;
    let mut meta = None;
    if let Some((meta_, code_)) = catch(|| enso_parser::metadata::parse(input)).flatten() {
        match meta_ {
            Ok(meta_) => meta = Some(meta_),
            Err(e) => eprintln!("Ignoring invalid metadata: {e}."),
        }
        code = code_;
    }
    state.base = str::as_ptr(code) as usize as u64;
    state.output = parse_and_serialize(code, parse, |tree| {
        enso_parser::serialization::serialize_tree(tree).expect(FAILED_SERIALIZE_AST)
    });
    state.metadata = meta;
    let result =
        unsafe { env.new_direct_byte_buffer(state.output.as_mut_ptr(), state.output.len()) };
    result.unwrap().into_raw()
}

/// Run the parser and serialize its tree.
///
/// Note [A Panic Must Not Reach The JVM]
/// =====================================
/// A panic that reaches the border of an `extern "system"` function aborts the process, and so ends
/// the whole engine for a bug in the parser, on a text that the user may only be halfway through
/// typing (#1131). So the text becomes a syntax error instead. The message of the panic is still on
/// the standard error output. Each call has its own [`Parser`], so nothing is left in a state that
/// the next one could see.
fn parse_and_serialize<'s>(
    code: &'s str,
    parse: impl FnOnce(&Parser, &'s str) -> Tree<'s>,
    serialize: impl Fn(&Tree<'s>) -> Vec<u8>,
) -> Vec<u8> {
    catch(|| serialize(&parse(&Parser::new(), code)))
        .unwrap_or_else(|| serialize(&enso_parser::unparsed(code)))
}

/// The result of the function, unless it panics. See Note [A Panic Must Not Reach The JVM].
fn catch<T>(f: impl FnOnce() -> T) -> Option<T> {
    panic::catch_unwind(panic::AssertUnwindSafe(f)).ok()
}

/// Parse a module. Returns a serialize format compatible with a lazy deserialization strategy.
///
/// # Safety
///
/// The state MUST be a value returned by `allocState` that has not been passed to `freeState`.
/// The input buffer contents MUST be valid UTF-8.
/// The contents of the returned buffer MUST NOT be accessed after another call to `parseInput`, or
/// a call to `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_parseModuleLazy(
    mut env: JNIEnv,
    _class: JClass,
    state: u64,
    input: JByteBuffer,
) -> jobject {
    let state = unsafe { &mut *(state as usize as *mut State) };
    let input = unsafe { decode_utf8_buffer(&env, &input) };

    state.output = parse_and_serialize(input, Parser::parse_module, |tree| {
        enso_parser::format::serialize(tree).expect(FAILED_SERIALIZE_AST)
    });

    let result =
        unsafe { env.new_direct_byte_buffer(state.output.as_mut_ptr(), state.output.len()) };
    result.unwrap().into_raw()
}

/// Parse a block. Returns a serialize format compatible with a lazy deserialization strategy.
///
/// # Safety
///
/// The state MUST be a value returned by `allocState` that has not been passed to `freeState`.
/// The input buffer contents MUST be valid UTF-8.
/// The contents of the returned buffer MUST NOT be accessed after another call to `parseInput`, or
/// a call to `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_parseBlockLazy(
    mut env: JNIEnv,
    _class: JClass,
    state: u64,
    input: JByteBuffer,
) -> jobject {
    let state = unsafe { &mut *(state as usize as *mut State) };
    let input = unsafe { decode_utf8_buffer(&env, &input) };

    state.output = parse_and_serialize(input, Parser::parse_block, |tree| {
        enso_parser::format::serialize(tree).expect(FAILED_SERIALIZE_AST)
    });

    let result =
        unsafe { env.new_direct_byte_buffer(state.output.as_mut_ptr(), state.output.len()) };
    result.unwrap().into_raw()
}

/// Determine the token variant of the provided input.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_isIdentOrOperator(
    env: JNIEnv,
    _class: JClass,
    input: JByteBuffer,
) -> u64 {
    let input = unsafe { decode_utf8_buffer(&env, &input) };
    catch(|| enso_parser::queries::is_ident_or_operator(input)).unwrap_or_default().into()
}

/// What should separate this expression from self argument applied to it: -1 to join with a dot,
/// or a non-negative number of spaces. See [`enso_parser::queries::self_arg_separator`].
///
/// # Safety
///
/// The input buffer contents MUST be valid UTF-8.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_selfArgSeparator(
    env: JNIEnv,
    _class: JClass,
    input: JByteBuffer,
) -> jint {
    let input = unsafe { decode_utf8_buffer(&env, &input) };
    catch(|| enso_parser::queries::self_arg_separator(input)).unwrap_or_default()
}

/// Whether the input is a single numeric literal, optionally negated. See
/// [`enso_parser::queries::is_numeric_literal`].
///
/// # Safety
///
/// The input buffer contents MUST be valid UTF-8.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_isNumericLiteral(
    env: JNIEnv,
    _class: JClass,
    input: JByteBuffer,
) -> jboolean {
    let input = unsafe { decode_utf8_buffer(&env, &input) };
    catch(|| enso_parser::queries::is_numeric_literal(&Parser::new(), input))
        .unwrap_or_default()
        .into()
}

/// The XXH3-128 digest of the input bytes, in the format of `hash-wasm`'s `xxhash128`. See
/// [`xx_hash_128_hex`].
///
/// # Safety
///
/// The input MUST be a direct-allocated buffer. Its contents may be any bytes.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_xxHash128(
    env: JNIEnv,
    _class: JClass,
    input: JByteBuffer,
) -> jstring {
    let input = unsafe { direct_buffer_bytes(&env, &input) };
    env.new_string(xx_hash_128_hex(input)).unwrap().into_raw()
}

/// The XXH3-128 digest (seed 0) of `input` in the format of `hash-wasm`'s `xxhash128`, which the
/// GUI uses (`app/ydoc-shared/src/ast/ffi.ts`): 32 lowercase hex digits of the canonical
/// (big-endian) form, high 64 bits first.
fn xx_hash_128_hex(input: &[u8]) -> String {
    format!("{:032x}", twox_hash::XxHash3_128::oneshot(input))
}

/// Return the `base` parameter to pass to the `Message` class along with the other output of the
/// most recent call to `parseInput`.
///
/// # Safety
///
/// The input MUST have been returned by `allocState`, and MUST NOT have previously been passed to
/// `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_getLastInputBase(
    _env: JNIEnv,
    _class: JClass,
    state: u64,
) -> u64 {
    let state = unsafe { &mut *(state as usize as *mut State) };
    state.base
}

/// Return the metadata associated with the most recent parse.
///
/// # Safety
///
/// The input MUST have been returned by `allocState`, and MUST NOT have previously been passed to
/// `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_getMetadata(
    _env: JNIEnv,
    _class: JClass,
    state: u64,
) -> u64 {
    let state = unsafe { &mut *(state as usize as *mut State) };
    match &state.metadata {
        Some(metadata) => {
            let metadata: *const _ = metadata;
            metadata as usize as u64
        }
        None => 0,
    }
}

/// Allocate a new parser state object. The returned value should be passed to `freeState` when no
/// longer needed.
#[allow(unsafe_code, clippy::box_default)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_allocState(
    _env: JNIEnv,
    _class: JClass,
) -> u64 {
    Box::into_raw(Box::new(State::default())) as _
}

/// Free the resources owned by the state object.
///
/// # Safety
///
/// The input MUST have been returned by `allocState`, and MUST NOT have previously been passed to
/// `freeState`.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_freeState(
    _env: JNIEnv,
    _class: JClass,
    state: u64,
) {
    if state != 0 {
        let state = unsafe { Box::from_raw(state as usize as *mut State) };
        drop(state);
    }
}

/// Returns the string template corresponding to the given warning ID.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_getWarningTemplate(
    env: JNIEnv,
    _class: JClass,
    id: u32,
) -> jstring {
    let message =
        enso_parser::syntax::WARNINGS.get(id as usize).copied().unwrap_or("Unknown warning ID");
    env.new_string(message).unwrap().into_raw()
}

/// Return the high bits of the UUID associated with the specified node.
///
/// # Safety
///
/// The `metadata` pointer MUST be 0, or a value returned by `Parser.getMetadata`. If it is the
/// latter, `parser.parseInput` MUST NOT have been called since the call to `getMetadata` that
/// returned the value.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_getUuidHigh(
    _env: JNIEnv,
    _class: JClass,
    metadata: u64,
    code_offset: u64,
    code_length: u64,
) -> u64 {
    get_uuid(metadata, code_offset, code_length).0
}

/// Return the low bits of the UUID associated with the specified node.
///
/// # Safety
///
/// The `metadata` pointer MUST be 0, or a value returned by `Parser.getMetadata`. If it is the
/// latter, `parser.parseInput` MUST NOT have been called since the call to `getMetadata` that
/// returned the value.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_org_enso_syntax2_Parser_getUuidLow(
    _env: JNIEnv,
    _class: JClass,
    metadata: u64,
    code_offset: u64,
    code_length: u64,
) -> u64 {
    get_uuid(metadata, code_offset, code_length).1
}

#[allow(unsafe_code)]
fn get_uuid(metadata: u64, code_offset: u64, code_length: u64) -> (u64, u64) {
    if metadata == 0 {
        return (0, 0);
    }
    let metadata = unsafe { &*(metadata as usize as *const enso_parser::metadata::Metadata) };
    let data = metadata.get_uuid(code_offset as usize, code_length as usize);
    match data {
        Some(uuid) => uuid.as_u64_pair(),
        None => (0, 0),
    }
}

/// # Safety
///
/// The input MUST be valid UTF-8.
#[allow(unsafe_code)]
unsafe fn decode_utf8_unchecked(input: &[u8]) -> &str {
    unsafe {
        if cfg!(debug_assertions) {
            std::str::from_utf8(input).unwrap()
        } else {
            std::str::from_utf8_unchecked(input)
        }
    }
}

/// # Safety
///
/// The input buffer contents MUST be valid UTF-8.
#[allow(unsafe_code)]
unsafe fn decode_utf8_buffer<'a>(env: &JNIEnv, buffer: &'a JByteBuffer) -> &'a str {
    unsafe { decode_utf8_unchecked(direct_buffer_bytes(env, buffer)) }
}

/// # Safety
///
/// The buffer MUST be direct-allocated, and MUST NOT be modified or freed while the returned slice
/// is in use.
#[allow(unsafe_code)]
unsafe fn direct_buffer_bytes<'a>(env: &JNIEnv, buffer: &'a JByteBuffer) -> &'a [u8] {
    unsafe {
        let ptr = env.get_direct_buffer_address(buffer).expect(DIRECT_ALLOCATED);
        let len = env.get_direct_buffer_capacity(buffer).expect(DIRECT_ALLOCATED);
        slice::from_raw_parts(ptr, len)
    }
}

// ====================
// === Parser state ===
// ====================

#[derive(Default, Debug)]
struct State {
    base: u64,
    output: Vec<u8>,
    metadata: Option<enso_parser::metadata::Metadata>,
}

mod static_trait_check {
    fn assert_send<T: Send>() {}
    fn assert_state_send() {
        // Require `State` to be `Send`-safe so that in Java it can be deallocated (or potentially
        // reused) by any thread.
        assert_send::<super::State>()
    }
}

// =============
// === Tests ===
// =============

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_becomes_a_syntax_error() {
        let code = "main =\n    f x:\n        y\n";
        let serialize =
            |tree: &Tree| enso_parser::serialization::serialize_tree(tree).expect("Serialization");
        let output = parse_and_serialize(code, |_, _| panic!("A fault of the test"), serialize);
        assert_eq!(output, serialize(&enso_parser::unparsed(code)));
        let parsed = parse_and_serialize(code, Parser::parse_module, serialize);
        assert_eq!(parsed, serialize(&Parser::new().parse_module(code)));
        assert_ne!(parsed, output);
    }

    /// Digests produced by `hash-wasm` 4.12.0 (`createXXHash128`), the GUI's implementation. The
    /// polyfill asserts the same vectors through the JVM in `ParserPolyfillTest`.
    #[test]
    fn xx_hash_128_matches_hash_wasm() {
        let cases: &[(&[u8], &str)] = &[
            (b"", "99aa06d3014798d86001c324468d497f"),
            (b"a", "a96faf705af16834e6c632b61e964e1f"),
            (b"main = 1 + 2", "b3e28b3039d1c052b34614ba4dd10ccd"),
            ("Größe ñ 日本語".as_bytes(), "33b9ef08583c475755be1135a98833b8"),
            ("😀👍🏽".as_bytes(), "7d8503939196d2b93fbb407fe858fce7"),
            (&[b'x'; 129], "e7f1abc92bce4135ae9ec8f29e5baa27"),
            (&[b'y'; 241], "9542183325e41bab97295e4657a9e196"),
        ];
        for (input, expected) in cases {
            assert_eq!(xx_hash_128_hex(input), *expected, "input: {input:?}");
        }
    }
}
