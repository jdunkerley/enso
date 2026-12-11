package org.enso.compiler.docs;

import static org.enso.scala.wrapper.ScalaConversions.asJava;

import java.util.ArrayList;
import java.util.List;
import org.enso.compiler.core.ConstantsNames;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.DefinitionArgument;
import org.enso.compiler.core.ir.Expression;
import org.enso.compiler.core.ir.Function.Lambda;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;
import org.enso.compiler.core.ir.expression.Application;
import org.enso.compiler.core.ir.module.scope.Definition;
import org.enso.compiler.core.ir.module.scope.definition.Method;
import org.enso.compiler.core.ir.type.Set;
import org.enso.compiler.data.BindingsMap;
import org.enso.compiler.pass.resolve.MethodDefinitions;
import org.enso.compiler.pass.resolve.TypeNames$;
import org.enso.compiler.pass.resolve.TypeSignatures;
import org.enso.compiler.pass.resolve.TypeSignatures$;
import org.enso.pkg.QualifiedName;

final class DocsUtils {
  private static final String ANY = "Standard.Base.Any.Any";

  private DocsUtils() {}

  static String toSignature(Method.Explicit m) {
    var sb = new StringBuilder();
    sb.append(m.methodName().name());
    var ret = processFnBody(m.body(), m.isStatic(), signatureParameters(m), sb);
    sb.append(" -> ").append(ret);
    return sb.toString();
  }

  /**
   * The parameter types of the signature line of {@code method}, {@code foo : A -> B -> C} giving
   * {@code A, B}; empty without one. {@code self} has no parameter on a signature line.
   */
  private static List<Expression> signatureParameters(IR method) {
    var meta = method.passData().get(TypeSignatures$.MODULE$);
    if (meta.isDefined()
        && meta.get() instanceof TypeSignatures.Signature sig
        && sig.signature() instanceof Type.Function fn) {
      return asJava(fn.args());
    }
    return List.of();
  }

  /**
   * @param signature the parameter types of the method's signature line, see {@link
   *     #signatureParameters}
   */
  private static String processFnBody(
      Expression body, boolean isStatic, List<Expression> signature, StringBuilder sb) {
    if (body instanceof Lambda fn) {
      var first = isStatic;
      var next = 0;
      for (var a : asJava(fn.arguments())) {
        Expression fromSignature = null;
        if (!(a.name() instanceof Name.Self)) {
          fromSignature = next < signature.size() ? signature.get(next) : null;
          next++;
        }
        if (first) {
          first = false;
          continue;
        }
        sb.append(" ").append(toSignature(a, fromSignature));
      }
      return extractTypeOrAny(fn.body());
    }
    return ANY;
  }

  static String toSignature(Method.Conversion m) {
    var sb = new StringBuilder();
    sb.append(m.methodName().name());
    processFnBody(m.body(), true, List.of(), sb);
    return sb.toString();
  }

  static String toSignature(Definition.Data d) {
    var sb = new StringBuilder();
    sb.append(d.name().name());
    for (var a : asJava(d.arguments())) {
      sb.append(" ").append(toSignature(a));
    }
    return sb.toString();
  }

  static String toFqnOrSimpleName(Name ir) {
    var typeNameOpt = ir.passData().get(MethodDefinitions.INSTANCE);
    if (typeNameOpt.isDefined()) {
      var typeName = (BindingsMap.Resolution) typeNameOpt.get();
      return typeName.target().qualifiedName().toString();
    }
    return ir.name();
  }

  static String toSignature(DefinitionArgument a) {
    return toSignature(a, null);
  }

  /**
   * @param fromSignature the argument's parameter type on the method's signature line, or {@code
   *     null}. An argument without an inline ascription takes it when it is, or contains, a
   *     function type (a union member, an operand of a type application), so its labels show:
   *     {@code map : ((item : Any) -> Any) -> Vector Any} / {@code map self function} renders
   *     {@code function:((item:Any) -> Any)}. Note [Named Parameters In Function Types].
   */
  private static String toSignature(DefinitionArgument a, Expression fromSignature) {
    var sb = new StringBuilder();
    if (a.suspended()) {
      sb.append("~");
    }
    var name = argName(a);
    sb.append(name);
    if (!ConstantsNames.SELF_ARGUMENT.equals(name)) {
      var type =
          fromSignature != null
                  && containsFunctionType(fromSignature)
                  && a.passData().get(TypeSignatures$.MODULE$).isEmpty()
              ? extractFromSignature(fromSignature)
              : extractTypeOrAny(a);
      sb.append(":").append(type);
    }
    if (a.defaultValue().isDefined()) {
      sb.append("=");
    }
    return sb.toString();
  }

  /**
   * Is the type a function type, or a union, intersection, error type or type application with one
   * inside (such as {@code Filter_Condition | ((item : Any) -> Boolean)}, {@code ((item : A) -> B)
   * ! Err} or {@code Vector (A -> B)})?
   */
  private static boolean containsFunctionType(Expression type) {
    return switch (type) {
      case Type.Function ignored -> true;
      case Set.Union union ->
          asJava(union.operands()).stream().anyMatch(DocsUtils::containsFunctionType);
      case Set.Intersection inter ->
          collectInter(inter, new ArrayList<>()).stream().anyMatch(DocsUtils::containsFunctionType);
      case Type.Error error ->
          containsFunctionType(error.typed()) || containsFunctionType(error.error());
      case Application.Prefix app ->
          asJava(app.arguments()).stream().anyMatch(a -> containsFunctionType(a.value()));
      default -> false;
    };
  }

  private static String argName(DefinitionArgument arg) {
    if (isBlankArg(arg)) {
      return "_";
    } else {
      return arg.name().name();
    }
  }

  /** Returns true if the argument represents an underscore (blank) argument. */
  private static boolean isBlankArg(DefinitionArgument arg) {
    if (arg.name() instanceof Name.Literal lit) {
      var loc = lit.identifiedLocation();
      if (loc != null) {
        // This checks if the argument used to be an underscore.
        return loc.length() == 1 && lit.name().length() > 1;
      }
    }
    return false;
  }

  private static String extractTypeOrAny(IR ir) {
    var meta = ir.passData().get(TypeSignatures$.MODULE$);
    if (meta.isDefined()) {
      var sigMeta = (TypeSignatures.Signature) meta.get();
      var sign = sigMeta.signature();
      var sigFqn = extractFqnOrNull(sign);
      if (sigFqn != null) {
        return sigFqn.toString();
      }
      var type = extractFromSignature(sign);
      return type;
    } else {
      if (ir instanceof Application.Force force) {
        return extractTypeOrAny(force.target());
      }
      var fqn = extractFqnOrNull(ir);
      return fqn == null ? ANY : fqn.toString();
    }
  }

  private static String extractFromSignature(Expression sign) {
    return switch (sign) {
      case Application.Prefix app -> {
        var typeConstructor = extractFqnOrNull(app.function());
        if (typeConstructor == null) {
          yield null;
        }
        var sb = new StringBuilder();
        sb.append("(");
        sb.append(typeConstructor);
        for (var a : asJava(app.arguments())) {
          sb.append(" ");
          sb.append(operandType(a.value()));
        }
        sb.append(")");
        yield sb.toString();
      }
      case Set.Union union -> extractSet(asJava(union.operands()), "|");
      case Set.Intersection inter -> extractSet(collectInter(inter, new ArrayList<>()), "&");
      case Type.Error error -> {
        var typ = extractFromSignature(error.typed());
        var err = extractFromSignature(error.error());
        yield typ + "!" + err;
      }
      case Type.Function fn -> {
        var sb = new StringBuilder();
        sb.append("(");
        var sep = "";
        var i = 0;
        for (var a : asJava(fn.args())) {
          // Note [Named Parameters In Function Types]: a label renders as
          // `(item:Type)`, in the style of an argument here.
          var label = fn.labelOf(i++);
          var typ = extractFromSignature(a);
          sb.append(sep);
          if (label.isDefined()) {
            sb.append("(").append(label.get()).append(":").append(typ).append(")");
          } else {
            sb.append(typ);
          }
          sep = " -> ";
        }
        var res = extractFromSignature(fn.result());
        sb.append(sep).append(res).append(")");
        yield sb.toString();
      }
      default -> {
        var fqn = extractFqnOrNull(sign);
        yield fqn == null ? ANY : fqn.toString();
      }
    };
  }

  /**
   * The type of an operand of a type application, {@code Vector T}: a name as {@link
   * #extractTypeOrAny} renders it, and a structured type (a function, labels included, an
   * application, a set) in full rather than as {@code Any}.
   */
  private static String operandType(Expression operand) {
    if (operand.passData().get(TypeSignatures$.MODULE$).isDefined()
        || operand instanceof Application.Force
        || extractFqnOrNull(operand) != null) {
      return extractTypeOrAny(operand);
    }
    var type = extractFromSignature(operand);
    return type == null ? ANY : type;
  }

  private static List<Expression> collectInter(Expression ir, List<Expression> append) {
    if (ir instanceof Set.Intersection inter) {
      var left = collectInter(inter.left(), append);
      return collectInter(inter.right(), left);
    } else {
      append.add(ir);
      return append;
    }
  }

  private static String extractSet(List<Expression> operands, String sep) {
    var sb = new StringBuilder();
    for (var op : operands) {
      if (sb.isEmpty()) {
        sb.append("(");
      } else {
        sb.append(sep);
      }
      var opType = extractFromSignature(op);
      sb.append(opType);
    }
    sb.append(")");
    return sb.toString();
  }

  private static QualifiedName extractFqnOrNull(IR ir) {
    var typeNameOpt = ir.passData().get(TypeNames$.MODULE$);
    if (typeNameOpt.isDefined()) {
      var typeName = (BindingsMap.Resolution) typeNameOpt.get();
      // Note [Eigentype References]: `X.type` prints as `….X.type`.
      return typeName.referencedName();
    }
    return null;
  }
}
