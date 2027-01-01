package org.enso.interpreter.node.expression.builtin.interop.generic;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.interop.ArityException;
import com.oracle.truffle.api.interop.UnsupportedTypeException;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.builtin.Builtins;
import org.enso.interpreter.runtime.callable.UnresolvedSymbol;
import org.enso.interpreter.runtime.data.text.Text;
import org.enso.interpreter.runtime.error.PanicException;

/**
 * The panics of the {@code Polyglot.*} methods for what they are given and cannot use: the errors
 * that Enso code gets for the same mistake, such as calling a method a Java object does not have.
 */
final class InteropPanics {
  private InteropPanics() {}

  @TruffleBoundary
  static PanicException notAConstructor(Node node, Object constructor) {
    var error =
        builtins(node)
            .error()
            .makeTypeErrorOfComment(
                Text.create("a polyglot constructor"),
                constructor,
                Text.create("`Polyglot.new` needs a polyglot constructor, but got {got}"));
    return new PanicException(error, node);
  }

  @TruffleBoundary
  static PanicException notInvokable(Node node, Object callable) {
    return new PanicException(builtins(node).error().makeNotInvokable(callable), node);
  }

  @TruffleBoundary
  static PanicException noSuchMethod(Node node, Object target, String name) {
    var builtins = builtins(node);
    var symbol = UnresolvedSymbol.build(name, builtins.getModule().getScope());
    return new PanicException(builtins.error().makeNoSuchMethod(target, symbol), node);
  }

  @TruffleBoundary
  static PanicException noSuchMember(Node node, Object target, String name) {
    var error = builtins(node).error().makeNoSuchFieldError(target, Text.create(name));
    return new PanicException(error, node);
  }

  @TruffleBoundary
  static PanicException arity(Node node, ArityException e) {
    var error =
        builtins(node)
            .error()
            .makeArityError(e.getExpectedMinArity(), e.getExpectedMaxArity(), e.getActualArity());
    return new PanicException(error, node);
  }

  @TruffleBoundary
  static PanicException unsupportedArguments(Node node, UnsupportedTypeException e) {
    var message = e.getMessage() == null ? "Unsupported argument types" : e.getMessage();
    var error =
        builtins(node).error().makeUnsupportedArgumentsError(e.getSuppliedValues(), message);
    return new PanicException(error, node);
  }

  private static Builtins builtins(Node node) {
    return EnsoContext.get(node).getBuiltins();
  }
}
