package org.enso.compiler.pass.lint;

import java.util.List;
import java.util.OptionalInt;
import org.enso.compiler.context.InlineContext;
import org.enso.compiler.context.ModuleContext;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Expression;
import org.enso.compiler.core.ir.Function;
import org.enso.compiler.core.ir.Literal;
import org.enso.compiler.core.ir.Module;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.core.ir.expression.Application;
import org.enso.compiler.core.ir.expression.Case;
import org.enso.compiler.core.ir.module.scope.definition.Method;
import org.enso.compiler.pass.IRProcessingPass;
import org.enso.compiler.pass.MiniIRPass;
import org.enso.compiler.pass.MiniPassFactory;
import org.enso.compiler.pass.desugar.GenerateMethodBodies$;
import org.enso.compiler.pass.resolve.TypeSignatures;
import org.enso.compiler.pass.resolve.TypeSignatures$;
import org.enso.scala.wrapper.ScalaConversions;
import scala.collection.immutable.Seq;

/**
 * Finds a type signature that lists more parameters than its definition can take. The suggestion
 * database reads such a surplus as the type of a returned function.
 *
 * <p>A definition may return a function, so a surplus alone is nothing wrong. It is reported only
 * when the result certainly cannot take the extra parameters: every value the definition returns,
 * through blocks, case branches and lambdas, is a number, a text or a vector. A result that is a
 * call or a name (of a variable, a method or a constructor) may be a function, so the check says
 * nothing: it runs on users' projects, and a missed surplus is better than a warning on correct
 * code.
 */
public final class SignatureParametersCheck implements MiniPassFactory {
  public static final SignatureParametersCheck INSTANCE = new SignatureParametersCheck();

  private SignatureParametersCheck() {}

  @Override
  public MiniIRPass createForModuleCompilation(ModuleContext moduleContext) {
    return new Mini();
  }

  @Override
  public MiniIRPass createForInlineCompilation(InlineContext inlineContext) {
    return null;
  }

  @Override
  public Seq<? extends IRProcessingPass> precursorPasses() {
    return ScalaConversions.asScala(
        List.of(GenerateMethodBodies$.MODULE$, TypeSignatures$.MODULE$));
  }

  @Override
  public Seq<? extends IRProcessingPass> invalidatedPasses() {
    return ScalaConversions.asScala(List.of());
  }

  private static final class Mini extends MiniIRPass {
    /** A local signature line belongs to a binding, which the traversal comes to. */
    @Override
    public Expression transformExpression(Expression expr) {
      if (expr instanceof Expression.Binding binding) {
        check(binding, binding.name().name(), binding.expression());
      }
      return expr;
    }

    /** Methods are not expressions, so the traversal does not come to them. */
    @Override
    public Module transformModule(Module moduleIr) {
      for (var definition : ScalaConversions.asJava(moduleIr.bindings())) {
        if (definition instanceof Method.Explicit method) {
          check(method, method.methodName().name(), method.body());
        }
      }
      return moduleIr;
    }

    private static void check(IR definition, String name, Expression body) {
      var meta = definition.passData().get(TypeSignatures$.MODULE$);
      if (meta.isEmpty()
          || !(meta.get() instanceof TypeSignatures.Signature signature)
          || !(signature.signature() instanceof Type.Function type)) {
        return;
      }
      var listed = type.args().size();
      var taken = 0;
      var result = strip(body);
      while (result instanceof Function.Lambda lambda) {
        for (var argument : ScalaConversions.asJava(lambda.arguments())) {
          // A method's synthetic `self` is never listed; one written out may be.
          if (!(argument.name() instanceof Name.Self self && self.synthetic())) {
            taken++;
          }
        }
        result = strip(lambda.body());
      }
      if (listed <= taken) {
        return;
      }
      var more = parametersAtMost(result);
      if (more.isEmpty() || listed - taken <= more.getAsInt()) {
        return;
      }
      var text =
          "The signature of `"
              + name
              + "` lists "
              + listed
              + " parameters, but the definition takes at most "
              + (taken + more.getAsInt())
              + ".";
      definition
          .getDiagnostics()
          .add(new Warning.SignatureParameters(definition.identifiedLocation(), text));
    }

    /**
     * How many arguments the value of {@code expr} can take at most, or empty when that is not
     * certain.
     */
    private static OptionalInt parametersAtMost(Expression expr) {
      return switch (strip(expr)) {
        case Literal ignored -> OptionalInt.of(0);
        case Application.Sequence ignored -> OptionalInt.of(0);
        case Expression.Block block -> parametersAtMost(block.returnValue());
        case Function.Lambda lambda -> {
          var more = parametersAtMost(lambda.body());
          yield more.isEmpty() ? more : OptionalInt.of(lambda.arguments().size() + more.getAsInt());
        }
        case Case.Expr caseOf -> {
          var most = OptionalInt.empty();
          for (var branch : ScalaConversions.asJava(caseOf.branches())) {
            var more = parametersAtMost(branch.expression());
            if (more.isEmpty()) {
              yield more;
            }
            most = OptionalInt.of(Math.max(most.orElse(0), more.getAsInt()));
          }
          yield most;
        }
        default -> OptionalInt.empty();
      };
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
