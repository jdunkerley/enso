package org.enso.compiler.pass.resolve;

import java.util.function.Function;
import org.enso.compiler.core.ir.Expression;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;

/**
 * Named parameters of a function type: {@code (item : Any) -> Any}. See Note [Named Parameters In
 * Function Types].
 */
public final class NamedParameters {
  private NamedParameters() {}

  /* Note [Named Parameters In Function Types]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A parameter of a function type may be named:
   *
   *     map self (function : (item : Any) -> Any) = ...
   *     fold : Any -> ((accumulator : Any) -> (item : Any) -> Any) -> Any
   *
   * The name is descriptive only. The IDE shows it and names the parameters
   * of a lambda it creates after it; nothing checks that a lambda uses it, and
   * it adds no run-time check: a function type is checked as `Function`
   * whatever its parameters (`IrTruffleUtils.forFunction`).
   *
   * In the IR a named parameter is a `Type.Ascription` whose `typed` is a
   * `Name.Literal` with a variable's spelling (not starting with an upper-case
   * letter), standing directly in `Type.Function.args`. Only there: an
   * ascription anywhere else in a type keeps its meaning. Passes that walk a
   * type must not look the name up:
   *
   * - `TypeSignatures` leaves the ascription in place instead of turning it
   *   into its typed expression with a signature attached. That holds for a
   *   function type reached through an expression-level ascription too
   *   (`(x-> x) : (item : Integer) -> Integer`), whose signature is a
   *   `Type.Function` itself and so is not walked by `resolveExpression`;
   * - `TypeNames` and `GlobalNames` resolve the parameter's type, never its
   *   name (both through `mapTypes`);
   * - `AliasAnalysis` defines the name in a scope of its own, as it defines a
   *   type set member's label: every name keeps its alias information (later
   *   passes require it), and the name neither refers to a variable of the
   *   same spelling nor clashes with another parameter's;
   * - `SuspendedArguments` reads the arguments of a method's signature, and
   *   unwraps a name (`typeOf`): `(x : Suspended)` suspends as `Suspended`;
   * - `SuggestionBuilder` renders it as `(name : Type)`, so the suggestion
   *   database's `reprType` keeps the name, and `DocsUtils` as `(name:Type)`
   *   in the API signature files (`docs/api`). A method's own arguments are
   *   never named after a named parameter of its signature.
   */

  /**
   * The name of a named parameter of a function type, or {@code null} when {@code parameter} is not
   * one.
   *
   * @param parameter an element of {@link Type.Function#args()}
   */
  public static Name.Literal nameOf(Expression parameter) {
    if (parameter instanceof Type.Ascription asc
        && asc.typed() instanceof Name.Literal name
        && !name.isMethod()
        && isVariableName(name.name())) {
      return name;
    }
    return null;
  }

  /**
   * The type of a parameter of a function type: the type of a named parameter, otherwise the
   * parameter itself.
   */
  public static Expression typeOf(Expression parameter) {
    return nameOf(parameter) != null ? ((Type.Ascription) parameter).signature() : parameter;
  }

  /** Whether any parameter of {@code fn} is named. */
  public static boolean hasNamedParameters(Type.Function fn) {
    return fn.args().exists(a -> nameOf(a) != null);
  }

  /**
   * Applies {@code f} to every type in {@code fn}: each parameter's type (leaving a parameter's
   * name as it is) and the result.
   */
  public static Type.Function mapTypes(Type.Function fn, Function<Expression, Expression> f) {
    var args =
        fn.args()
            .map(
                a -> {
                  if (nameOf(a) != null) {
                    var asc = (Type.Ascription) a;
                    return (Expression)
                        asc.copyBuilder().signature(f.apply(asc.signature())).build();
                  } else {
                    return f.apply(a);
                  }
                });
    return fn.copyBuilder().args(args).result(f.apply(fn.result())).build();
  }

  private static boolean isVariableName(String name) {
    return !name.isEmpty() && !Character.isUpperCase(name.charAt(0));
  }
}
