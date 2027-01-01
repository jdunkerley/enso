package org.enso.interpreter.runtime.tag;

import com.oracle.truffle.api.instrumentation.Tag;

/**
 * Marks the nodes of expressions that carry no ID: each expression or call has either this tag or
 * {@link IdentifiedTag}.
 *
 * <p>An instrument that wants the nodes with an ID shall ask for those without this tag ({@code
 * tagIsNot}), not for those with {@link IdentifiedTag} ({@code tagIs}). Truffle prepares every root
 * node for the tags of the {@code tagIs} filters, that of other languages too, before it looks at
 * any other filter; and the root nodes of Python throw when asked for a tag that Python does not
 * provide.
 */
public final class UnidentifiedTag extends Tag {}
