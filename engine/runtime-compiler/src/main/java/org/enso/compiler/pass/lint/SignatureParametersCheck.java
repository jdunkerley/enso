package org.enso.compiler.pass.lint;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.enso.compiler.context.InlineContext;
import org.enso.compiler.context.ModuleContext;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.DefinitionArgument;
import org.enso.compiler.core.ir.Expression;
import org.enso.compiler.core.ir.Function;
import org.enso.compiler.core.ir.Module;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.core.ir.expression.Case;
import org.enso.compiler.core.ir.module.scope.definition.Method;
import org.enso.compiler.pass.IRProcessingPass;
import org.enso.compiler.pass.MiniIRPass;
import org.enso.compiler.pass.MiniPassFactory;
import org.enso.compiler.pass.desugar.GenerateMethodBodies$;
import org.enso.compiler.pass.desugar.LambdaShorthandToLambda$;
import org.enso.compiler.pass.resolve.TypeSignatures;
import org.enso.compiler.pass.resolve.TypeSignatures$;
import org.enso.scala.wrapper.ScalaConversions;
import scala.collection.immutable.Seq;

/**
 * Finds a type signature that lists more parameters than its definition takes. The suggestion
 * database and the API docs read such a surplus as the type of a returned function.
 *
 * <p>The IR flattens {@code A -> (B -> C)} into {@code A -> B -> C}, so a surplus is reported when
 *
 * <ul>
 *   <li>every value the definition returns is written as a function (a lambda, or a method name
 *       such as {@code .to_text}), and no lambda takes as many parameters as the surplus, or
 *   <li>otherwise, the surplus is written outside brackets in the source: a returned function's
 *       type is bracketed.
 * </ul>
 */
public final class SignatureParametersCheck implements MiniPassFactory {
  public static final SignatureParametersCheck INSTANCE = new SignatureParametersCheck();

  private SignatureParametersCheck() {}

  @Override
  public MiniIRPass createForModuleCompilation(ModuleContext moduleContext) {
    try {
      return new Mini(moduleContext.module().getCharacters());
    } catch (IOException e) {
      return null;
    }
  }

  @Override
  public MiniIRPass createForInlineCompilation(InlineContext inlineContext) {
    return null;
  }

  @Override
  public Seq<? extends IRProcessingPass> precursorPasses() {
    return ScalaConversions.asScala(
        List.of(
            GenerateMethodBodies$.MODULE$,
            LambdaShorthandToLambda$.MODULE$,
            TypeSignatures$.MODULE$));
  }

  @Override
  public Seq<? extends IRProcessingPass> invalidatedPasses() {
    return ScalaConversions.asScala(List.of());
  }

  private static final class Mini extends MiniIRPass {
    private final CharSequence source;

    Mini(CharSequence source) {
      this.source = source;
    }

    @Override
    public MiniIRPass prepare(IR parent, Expression child) {
      return null;
    }

    @Override
    public Expression transformExpression(Expression expr) {
      return expr;
    }

    @Override
    public Module transformModule(Module moduleIr) {
      moduleIr
          .preorder()
          .foreach(
              ir -> {
                switch (ir) {
                  case Method.Explicit method ->
                      check(method, method.methodName().name(), method.body());
                  case Expression.Binding binding ->
                      check(binding, binding.name().name(), binding.expression());
                  default -> {}
                }
                return null;
              });
      return moduleIr;
    }

    private void check(IR definition, String name, Expression body) {
      var meta = definition.passData().get(TypeSignatures$.MODULE$);
      if (meta.isEmpty()
          || !(meta.get() instanceof TypeSignatures.Signature signature)
          || !(signature.signature() instanceof Type.Function type)
          || type.identifiedLocation() == null) {
        return;
      }
      var listed = type.args().size();
      var arguments = new ArrayList<DefinitionArgument>();
      var result = strip(body);
      while (result instanceof Function.Lambda lambda) {
        arguments.addAll(ScalaConversions.asJava(lambda.arguments()));
        result = strip(lambda.body());
      }
      var taken = (int) arguments.stream().filter(a -> !a.name().name().equals("self")).count();
      var surplus = listed - taken;
      if (surplus <= 0) {
        return;
      }
      var returned = new ArrayList<Expression>();
      returnedValues(result, returned);
      // A method name (`.to_text`) is a function too, of a number of parameters the source does not
      // tell.
      var widestLambda = returned.stream().mapToInt(Mini::arity).max().orElse(0);
      var allFunctions =
          widestLambda > 0
              && returned.stream()
                  .allMatch(e -> arity(e) > 0 || e instanceof Name.Literal m && m.isMethod());
      String text;
      if (allFunctions) {
        if (widestLambda >= surplus) {
          return;
        }
        text =
            "The signature of `"
                + name
                + "` says its result is a function of "
                + surplus
                + " parameters, but every function it returns takes "
                + widestLambda
                + ".";
      } else {
        var written = unbracketedParameters(type);
        if (written <= taken) {
          return;
        }
        text =
            "The signature of `"
                + name
                + "` lists "
                + written
                + " parameters, but the definition takes "
                + taken
                + ". Remove the surplus, or write the type of a returned function in brackets:"
                + " `A -> (B -> C)`.";
      }
      definition
          .getDiagnostics()
          .add(new Warning.SignatureParameters(type.identifiedLocation(), text));
    }

    /** The number of arrows of the signature's source that are outside every bracket. */
    private int unbracketedParameters(Type.Function type) {
      var location = type.identifiedLocation();
      var start = location.start();
      var end = location.end();
      // Brackets around the whole signature are outside its location.
      if (previousNonSpace(start) == '(' && nextNonSpace(end) == ')') {
        return 0;
      }
      var depth = 0;
      var arrows = 0;
      for (var i = start; i < end; i++) {
        var c = source.charAt(i);
        if (c == '(' || c == '[') {
          depth++;
        } else if (c == ')' || c == ']') {
          depth--;
        } else if (depth == 0 && c == '-' && i + 1 < end && source.charAt(i + 1) == '>') {
          arrows++;
        }
      }
      return arrows;
    }

    private char previousNonSpace(int offset) {
      var i = offset - 1;
      while (i >= 0 && source.charAt(i) == ' ') {
        i--;
      }
      return i >= 0 ? source.charAt(i) : 0;
    }

    private char nextNonSpace(int offset) {
      var i = offset;
      while (i < source.length() && source.charAt(i) == ' ') {
        i++;
      }
      return i < source.length() ? source.charAt(i) : 0;
    }

    private static int arity(Expression function) {
      var count = 0;
      var expr = function;
      while (expr instanceof Function.Lambda lambda) {
        count += lambda.arguments().size();
        expr = strip(lambda.body());
      }
      return count;
    }

    /** The expressions whose value {@code expr} returns, through blocks and case branches. */
    private static void returnedValues(Expression expr, List<Expression> into) {
      switch (strip(expr)) {
        case Expression.Block block -> returnedValues(block.returnValue(), into);
        case Case.Expr caseOf -> {
          for (var branch : ScalaConversions.asJava(caseOf.branches())) {
            returnedValues(branch.expression(), into);
          }
        }
        case Expression other -> into.add(other);
      }
    }

    /** The expression inside an empty block or a type ascription. */
    private static Expression strip(Expression expr) {
      return switch (expr) {
        case Expression.Block block when block.expressions().isEmpty() ->
            strip(block.returnValue());
        case Type.Ascription ascription -> strip(ascription.typed());
        default -> expr;
      };
    }
  }
}
