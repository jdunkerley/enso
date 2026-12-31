package org.enso.compiler.core.ir;

import org.enso.compiler.core.ir.module.scope.Definition;
import org.enso.runtime.parser.dsl.GenerateFields;
import org.enso.runtime.parser.dsl.GenerateIR;
import org.enso.runtime.parser.dsl.IRChild;
import org.enso.runtime.parser.dsl.IRField;
import scala.Option;
import scala.collection.immutable.List;

public interface Type extends Expression {
  @Override
  Type mapExpressions(java.util.function.Function<Expression, Expression> fn);

  @Override
  Type setLocation(Option<IdentifiedLocation> location);

  @Override
  Type duplicate(
      boolean keepLocations,
      boolean keepMetadata,
      boolean keepDiagnostics,
      boolean keepIdentifiers);

  /* Note [Named Parameters In Function Types]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A parameter of a function type may carry a label:
   *
   *     map self (function : (item : Any) -> Any) = ...
   *     fold : Any -> ((accumulator : Any) -> (item : Any) -> Any) -> Any
   *
   * The label is descriptive only. The IDE shows it and names the parameters
   * of a lambda it creates after it; nothing checks that a lambda uses it, and
   * it adds no run-time check: a function type is checked as `Function`
   * whatever its parameters (`IrTruffleUtils.forFunction`).
   *
   * `(name : Type)` in a function type's parameter position, with `name`
   * spelled as a variable name (below), is always a label, whether or not a
   * binding of that name is in scope. (Before labels existed the name was
   * looked up as a type and, when a binding of that name happened to exist,
   * the parameter's type was quietly replaced by that binding; that accident
   * is not kept.)
   *
   * The invariant: after translation (`TreeToIr`, where the `->` of a type is
   * built), a function type's parameters are plain types and their labels are
   * data, `Function.labels`. The label is never an IR name, so no pass that
   * walks a type sees it, looks it up or defines it. Only the renderers read
   * it: `SuggestionBuilder` (`(name : Type)` in the suggestion database's
   * `reprType`) and `DocsUtils` (`(name:Type)` in the `docs/api` files). A
   * method's own arguments are never named after a label of its signature.
   *
   * A label is a variable name as the parser classifies identifiers: `item`
   * and `_item` (a leading underscore is a variable name elsewhere too, a
   * binding or a constructor field) are labels; a name the parser takes for a
   * type, one starting with an upper-case letter in any script, is not.
   * `(~action : Any) -> Any` is not a label either: a suspended parameter is
   * spelled with the `Suspended` type, `(action : Suspended) -> Any`.
   *
   * Three spellings are rejected at translation, each with its own message: a
   * label spelled like a type (`(Foo : Any) -> Any`), a labelled parameter with
   * something around it (`~(x : Any) -> Any`), and a labelled result, however
   * it is spelled (`Integer -> (x : Integer)`). The first and the last are
   * rejected whether or not the name resolves. On `develop` before labels,
   * `(Integer : Text) -> Integer` and, with a binding `x` in scope,
   * `Integer -> (x : Integer)` compiled (the name was looked up as a type and
   * the ascription meant nothing); they are syntax errors now, on purpose.
   */

  /** A function type, {@code A -> B -> C}. See Note [Named Parameters In Function Types]. */
  @GenerateIR(interfaces = {Type.class})
  final class Function extends TypeFunctionGen {
    /**
     * @param args the types of the parameters
     * @param result the type of the result
     * @param labels the parameters' labels: empty when no parameter has one, otherwise one entry
     *     per parameter, {@code None} for a parameter without a label
     */
    @GenerateFields
    public Function(
        @IRChild List<Expression> args,
        @IRChild Expression result,
        @IRField List<Option<String>> labels,
        IdentifiedLocation identifiedLocation,
        MetadataStorage passData) {
      super(args, result, labels, identifiedLocation, passData);
      assert labels.isEmpty() || labels.size() == args.size()
          : "One label per parameter, or none: " + labels + " for " + args;
    }

    public static Builder builder() {
      return new Builder().args(emptyScalaList()).labels(emptyScalaList());
    }

    public Builder copyBuilder() {
      return new Builder(this);
    }

    /**
     * The label of the parameter at {@code index}, if it has one.
     *
     * @param index an index into {@link #args()}
     */
    public Option<String> labelOf(int index) {
      return labels().isEmpty() ? Option.empty() : labels().apply(index);
    }

    @Override
    public String showCode(int indent) {
      var sb = new StringBuilder();
      var i = 0;
      for (var it = args().iterator(); it.hasNext(); i++) {
        var arg = it.next().showCode();
        var label = labelOf(i);
        sb.append(label.isDefined() ? "(" + label.get() + " : " + arg + ")" : arg).append(" -> ");
      }
      return sb.append(result().showCode()).toString();
    }
  }

  /** The ascription of a type to a value */
  @GenerateIR(interfaces = {Type.class, Definition.class, IRKind.Primitive.class})
  final class Ascription extends TypeAscriptionGen {
    public static final String NAME = ":";

    /**
     * @param typed the expression being ascribed a type
     * @param signature the signature being ascribed to `typed`
     */
    @GenerateFields
    public Ascription(
        @IRChild Expression typed,
        @IRChild Expression signature,
        @IRField AscriptionReason reason,
        IdentifiedLocation identifiedLocation,
        MetadataStorage passData) {
      super(typed, signature, reason, identifiedLocation, passData);
    }

    public static Builder builder() {
      return new Builder().reason(AscriptionReason.empty());
    }

    public Builder copyBuilder() {
      return new Builder(this);
    }

    public Ascription copyWithTyped(Expression typed) {
      return new Builder(this).typed(typed).build();
    }

    @Override
    public String showCode(int indent) {
      return typed().showCode(indent) + " : " + signature().showCode(indent);
    }
  }

  /** Represents the ascription of an error context to an expression */
  @GenerateIR(interfaces = {Type.class, IRKind.Primitive.class})
  final class Error extends TypeErrorGen {
    public static final String NAME = "!";

    /**
     * @param typed The expression being ascribed an error context.
     * @param error The error being ascribed.
     */
    @GenerateFields
    public Error(
        @IRChild Expression typed,
        @IRChild Expression error,
        IdentifiedLocation identifiedLocation,
        MetadataStorage passData) {
      super(typed, error, identifiedLocation, passData);
    }

    public static Builder builder() {
      return new Builder();
    }

    public Builder copyBuilder() {
      return new Builder(this);
    }

    @Override
    public String showCode(int indent) {
      return "(" + typed().showCode(indent) + " ! " + error().showCode(indent) + ")";
    }
  }

  private static <T> scala.collection.immutable.List<T> emptyScalaList() {
    return scala.collection.immutable.List$.MODULE$.empty();
  }
}
