package org.enso.compiler.pass.lint;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.enso.compiler.context.InlineContext;
import org.enso.compiler.context.ModuleContext;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.CallArgument;
import org.enso.compiler.core.ir.DefinitionArgument;
import org.enso.compiler.core.ir.Expression;
import org.enso.compiler.core.ir.Function;
import org.enso.compiler.core.ir.Literal;
import org.enso.compiler.core.ir.Module;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.core.ir.expression.Application;
import org.enso.compiler.core.ir.expression.warnings.Shadowed;
import org.enso.compiler.core.ir.module.scope.Definition;
import org.enso.compiler.core.ir.module.scope.definition.Method;
import org.enso.compiler.data.BindingsMap;
import org.enso.compiler.pass.IRProcessingPass;
import org.enso.compiler.pass.MiniIRPass;
import org.enso.compiler.pass.MiniPassFactory;
import org.enso.compiler.pass.analyse.BindingAnalysis$;
import org.enso.compiler.pass.resolve.GenericAnnotations$;
import org.enso.compiler.pass.resolve.GlobalNames$;
import org.enso.compiler.pass.resolve.MethodCalls$;
import org.enso.compiler.pass.resolve.MethodDefinitions;
import org.enso.compiler.pass.resolve.ModuleAnnotations;
import org.enso.compiler.pass.resolve.TypeSignatures;
import org.enso.compiler.pass.resolve.TypeSignatures$;
import org.enso.scala.wrapper.ScalaConversions;
import scala.collection.immutable.Seq;

/**
 * Checks the parameters of widget resolvers: functions given as an argument's annotation ({@code
 * @arg resolver}), which the IDE's widget query ({@code Standard.Base.Metadata.Widget_Query})
 * applies to the call. A resolver's first open parameter receives the call's subject, under any
 * name; every other open parameter must be an argument of the annotated method, defaulted to
 * {@code Nothing}, or {@code search} (a {@code Text}, defaulted to {@code ""}). A parameter
 * applied in the annotation ({@code (resolver flag=True)}) is configuration and not checked.
 *
 * <p>Only an annotation that names a parameter of the annotated method or constructor is checked;
 * any other is no widget annotation. A resolver is found from the annotation's head: a lambda gives
 * its own parameters; a name that resolves to a module method (of this or another module), or to a
 * static method that a type's module defines on that type and that says it gives a {@code Widget},
 * gives that method's parameters, minus those the annotation applies.
 *
 * <p>The check runs on users' projects, so it says nothing where it is not sure: a method whose open
 * parameters all have defaults is called where it is named, so it is the widget itself; parameters
 * with a repeated name cannot be told apart; and a head that resolves to anything else (a
 * constructor, an instance method, a conversion such as {@code Widget.from}, an extension method
 * declared outside the type's module) is not read. A computed function (an application whose head is
 * itself a lambda) is reported: the parameters of a resolver must be readable from its source.
 */
public final class ResolverSignatureCheck implements MiniPassFactory {
  public static final ResolverSignatureCheck INSTANCE = new ResolverSignatureCheck();

  private static final String TEXT = "Standard.Base.Data.Text.Text";
  private static final String WIDGET = "Standard.Base.Metadata.Widget";

  static final String COMPUTED =
      "Write a resolver as a lambda or a reference to a method, so its parameters can be checked.";

  private ResolverSignatureCheck() {}

  @Override
  public MiniIRPass createForModuleCompilation(ModuleContext moduleContext) {
    return new Mini(moduleContext.getName());
  }

  @Override
  public MiniIRPass createForInlineCompilation(InlineContext inlineContext) {
    return null;
  }

  @Override
  public Seq<? extends IRProcessingPass> precursorPasses() {
    return ScalaConversions.asScala(
        List.of(GlobalNames$.MODULE$, MethodCalls$.MODULE$, GenericAnnotations$.MODULE$));
  }

  @Override
  public Seq<? extends IRProcessingPass> invalidatedPasses() {
    return ScalaConversions.asScala(List.of());
  }

  /**
   * A parameter of a resolver.
   *
   * @param name its name
   * @param type its ascribed type, as source, or {@code null}
   * @param dflt its default value, or {@code null}
   * @param scope the module it is written in, which `type` is resolved in
   */
  record Parameter(String name, Expression type, Expression dflt, Module scope) {
    static Parameter of(DefinitionArgument arg, Module scope) {
      return new Parameter(
          arg.name().name(),
          arg.ascribedType().isDefined() ? arg.ascribedType().get() : null,
          arg.defaultValue().isDefined() ? arg.defaultValue().get() : null,
          scope);
    }
  }

  /** Whether a type written somewhere is a given one, as far as can be told. */
  private enum Matches {
    YES,
    NO,
    UNKNOWN
  }

  /**
   * Whether `written`, a type as written in the module `scope`, is the type of the qualified name
   * `qualifiedName`. The name is looked up in the module's bindings, which every module has by the
   * time a module is linted, so the answer does not depend on the order of compilation.
   */
  private static Matches isType(Expression written, Module scope, String qualifiedName) {
    if (!(written instanceof Name name)) {
      return Matches.NO;
    }
    var spelled = name.showCode().strip();
    if (spelled.equals(qualifiedName)) {
      return Matches.YES;
    }
    var meta = scope.passData().get(BindingAnalysis$.MODULE$);
    if (meta.isDefined() && meta.get() instanceof BindingsMap bindings) {
      var found =
          bindings.resolveQualifiedName(ScalaConversions.asScala(List.of(spelled.split("\\."))));
      if (found.isRight()
          && found.toOption().get().head() instanceof BindingsMap.ResolvedType type) {
        return type.qualifiedName().toString().equals(qualifiedName) ? Matches.YES : Matches.NO;
      }
    }
    return Matches.UNKNOWN;
  }

  private static final class Mini extends MiniIRPass {
    private final org.enso.pkg.QualifiedName moduleName;

    Mini(org.enso.pkg.QualifiedName moduleName) {
      this.moduleName = moduleName;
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
      var ctx = new Context(moduleName, moduleIr);
      for (var bind : ScalaConversions.asJava(moduleIr.bindings())) {
        switch (bind) {
          case Method.Explicit method -> {
            var arguments = lambdaArguments(method.body());
            for (var annotation : annotationsOf(method)) {
              if (namesOneOf(annotation, arguments)) {
                check(
                    ctx, method, annotation, method.methodName().name(), argumentNames(arguments));
              }
            }
          }
          case Definition.Type type -> {
            for (var member : ScalaConversions.asJava(type.members())) {
              if (member instanceof Definition.Data data) {
                var arguments = ScalaConversions.asJava(data.arguments());
                for (var annotation : ScalaConversions.asJava(data.annotations())) {
                  if (namesOneOf(annotation, arguments)) {
                    check(ctx, data, annotation, data.name().name(), argumentNames(arguments));
                  }
                }
              }
            }
          }
          default -> {}
        }
      }
      return moduleIr;
    }
  }

  private static List<Name.GenericAnnotation> annotationsOf(IR ir) {
    var found = new ArrayList<Name.GenericAnnotation>();
    var option = ir.passData().get(GenericAnnotations$.MODULE$);
    if (option.isDefined() && option.get() instanceof ModuleAnnotations.Annotations meta) {
      for (var annotation : ScalaConversions.asJava(meta.annotations())) {
        if (annotation instanceof Name.GenericAnnotation generic) {
          found.add(generic);
        }
      }
    }
    return found;
  }

  /**
   * The arguments of a function: those of its lambda and of the lambdas it directly returns. A
   * method of another module has its lambdas consolidated or not, depending on the order the
   * modules were compiled in.
   */
  private static List<DefinitionArgument> lambdaArguments(Expression body) {
    var arguments = new ArrayList<DefinitionArgument>();
    var expr = unwrap(body);
    while (expr instanceof Function.Lambda lam) {
      arguments.addAll(ScalaConversions.asJava(lam.arguments()));
      expr = unwrap(lam.body());
    }
    return arguments;
  }

  /** Whether the annotation is for one of the arguments, as a widget annotation is. */
  private static boolean namesOneOf(
      Name.GenericAnnotation annotation, List<DefinitionArgument> arguments) {
    return arguments.stream().anyMatch(a -> a.name().name().equals(annotation.name()));
  }

  /**
   * Whether two of a function's parameters have one name. Lambda consolidation renames the first of
   * them, and warns about it, so what such a function reads cannot be told from its names.
   */
  private static boolean repeatsAName(List<DefinitionArgument> arguments) {
    var names = new HashSet<String>();
    for (var argument : arguments) {
      if (!names.add(argument.name().name())
          || ScalaConversions.asJava(argument.getDiagnostics().toList()).stream()
              .anyMatch(d -> d instanceof Shadowed.FunctionParam)) {
        return true;
      }
    }
    return false;
  }

  /** The names of a definition's arguments, {@code self} excluded. */
  private static Set<String> argumentNames(List<DefinitionArgument> arguments) {
    var names = new HashSet<String>();
    for (var arg : arguments) {
      var name = arg.name().name();
      if (!name.equals("self")) {
        names.add(name);
      }
    }
    return names;
  }

  /** The messages for one annotation of a method whose arguments are {@code names}. */
  private static List<String> problems(
      Context ctx, Name.GenericAnnotation annotation, String method, Set<String> names) {
    var texts = new ArrayList<String>();
    var expr = unwrap(annotation.expression());
    var open = openParameters(ctx, expr);
    if (open == null) {
      if (isComputed(expr)) {
        texts.add(COMPUTED);
      }
      return texts;
    }
    var head = headName(expr);
    var strangers = new ArrayList<String>();
    for (var i = 1; i < open.size(); i++) {
      var p = open.get(i);
      if (p.name().equals("search")) {
        var typeOk = p.type() == null || isType(p.type(), p.scope(), TEXT) != Matches.NO;
        var defaultOk = p.dflt() instanceof Literal.Text t && t.text().isEmpty();
        if (!typeOk || !defaultOk) {
          texts.add(
              "The resolver of `"
                  + annotation.name()
                  + "` takes `search`, which must be a `Text` defaulted to `\"\"`.");
        }
      } else if (!names.contains(p.name())) {
        strangers.add(p.name());
      } else if (p.dflt() == null || !p.dflt().showCode().strip().equals("Nothing")) {
        texts.add(
            "The resolver of `"
                + annotation.name()
                + "` reads `"
                + p.name()
                + "`, which must default to `Nothing`.");
      }
    }
    if (!strangers.isEmpty()) {
      var listed = "`" + String.join("`, `", strangers) + "`";
      var example = strangers.get(0);
      texts.add(
          "The resolver of `"
              + annotation.name()
              + "` (`"
              + head
              + "`) has "
              + (strangers.size() == 1 ? "a parameter " : "parameters ")
              + listed
              + (strangers.size() == 1
                  ? " that is not an argument of `"
                  : " that are not arguments of `")
              + method
              + "`, nor `search`. Pre-apply configuration in the annotation (`("
              + head
              + " "
              + example
              + "=…)`), or write the resolver as a lambda of the subject.");
    }
    return texts;
  }

  /**
   * Reports the problems of one annotation on its definition (the compiler reports the diagnostics
   * of the module's IR tree, which annotations held as metadata are not part of), at the
   * annotation's location.
   */
  private static void check(
      Context ctx,
      IR definition,
      Name.GenericAnnotation annotation,
      String method,
      Set<String> names) {
    for (var text : problems(ctx, annotation, method, names)) {
      var location = annotation.identifiedLocation();
      definition
          .getDiagnostics()
          .add(
              new Warning.ResolverSignature(
                  location != null ? location : definition.identifiedLocation(), text));
    }
  }

  /** Strips the parentheses-free wrappers the passes leave around an expression. */
  private static Expression unwrap(Expression expr) {
    if (expr instanceof org.enso.compiler.core.ir.Expression.Block block
        && block.expressions().isEmpty()) {
      return unwrap(block.returnValue());
    }
    return expr;
  }

  /**
   * The open parameters of the resolver {@code expr} is, or {@code null} when it is not one the
   * check can read (a widget, a constructor, a conversion, anything computed).
   */
  private static List<Parameter> openParameters(Context ctx, Expression expr) {
    switch (expr) {
      case Function.Lambda lam -> {
        var arguments = lambdaArguments(lam);
        if (repeatsAName(arguments)) {
          return null;
        }
        var params = new ArrayList<Parameter>();
        for (var arg : arguments) {
          params.add(Parameter.of(arg, ctx.ir()));
        }
        return params;
      }
      case Name.Literal lit -> {
        var target = moduleMethodOf(lit);
        var params =
            target == null
                ? null
                : methodParameters(ctx, target.module(), null, target.method().name());
        return params == null || isCalledAtOnce(params) ? null : params;
      }
      case Application.Prefix app -> {
        if (!(app.function() instanceof Name.Literal lit)) {
          return null;
        }
        List<Parameter> params = null;
        var target = moduleMethodOf(lit);
        if (target != null) {
          params = methodParameters(ctx, target.module(), null, target.method().name());
        } else {
          var type = lit.isMethod() ? selfType(app) : null;
          if (type != null) {
            params = methodParameters(ctx, type.module(), type.name(), lit.name());
          } else if (selfTarget(app) instanceof BindingsMap.ResolvedModule module) {
            params = methodParameters(ctx, module.module(), null, lit.name());
          }
        }
        if (params == null) {
          return null;
        }
        var open = new ArrayList<>(params);
        var first = true;
        for (var arg : ScalaConversions.asJava(app.arguments())) {
          if (!(arg instanceof CallArgument.Specified specified)) {
            continue;
          }
          var isSelf = first && (specified.isSynthetic() || lit.isMethod());
          first = false;
          if (isSelf || specified.isSynthetic()) {
            continue;
          }
          if (specified.name().isDefined()) {
            var name = specified.name().get().name();
            open.removeIf(p -> p.name().equals(name));
          } else if (!open.isEmpty()) {
            open.remove(0);
          }
        }
        return !app.hasDefaultsSuspended() && isCalledAtOnce(open) ? null : open;
      }
      default -> {
        return null;
      }
    }
  }

  /**
   * Whether a method with these parameters still open is called where it is named: every one has a
   * default, so the annotation is the method's result (a widget), not a function.
   */
  private static boolean isCalledAtOnce(List<Parameter> open) {
    return !open.isEmpty() && open.stream().allMatch(p -> p.dflt() != null);
  }

  /** Whether {@code expr} computes a function the check cannot read. */
  private static boolean isComputed(Expression expr) {
    return expr instanceof Application.Prefix app && app.function() instanceof Function.Lambda;
  }

  private static String headName(Expression expr) {
    return switch (expr) {
      case Name.Literal lit -> lit.name();
      case Application.Prefix app when app.function() instanceof Name.Literal lit -> {
        var type = lit.isMethod() ? selfType(app) : null;
        yield type == null ? lit.name() : type.name() + "." + lit.name();
      }
      default -> "resolver";
    };
  }

  /**
   * What a method call's first argument names, or {@code null}: the module of {@code Module.method}
   * (and the synthetic self of a bare reference to a module method), or the type of {@code
   * Type.method}.
   */
  private static BindingsMap.ResolvedName selfTarget(Application.Prefix app) {
    var args = ScalaConversions.asJava(app.arguments());
    if (args.isEmpty() || !(args.get(0) instanceof CallArgument.Specified first)) {
      return null;
    }
    var meta = first.value().passData().get(GlobalNames$.MODULE$);
    if (meta.isDefined() && meta.get() instanceof BindingsMap.Resolution res) {
      return res.target();
    }
    return null;
  }

  /**
   * A type, by the module that defines it.
   *
   * @param module the module
   * @param name the type's name
   */
  private record TypeReference(BindingsMap.ModuleReference module, String name) {}

  /**
   * The type a method call's first argument names, as {@code Type} or {@code Module.Type}, or
   * {@code null}. A type that a module only re-exports is not found through it.
   */
  private static TypeReference selfType(Application.Prefix app) {
    if (selfTarget(app) instanceof BindingsMap.ResolvedType type) {
      return new TypeReference(type.module(), type.tp().name());
    }
    var args = ScalaConversions.asJava(app.arguments());
    if (!args.isEmpty()
        && args.get(0) instanceof CallArgument.Specified first
        && first.value() instanceof Application.Prefix qualified
        && qualified.function() instanceof Name.Literal typeName
        && typeName.isMethod()
        && qualified.arguments().size() == 1
        && selfTarget(qualified) instanceof BindingsMap.ResolvedModule module) {
      return new TypeReference(module.module(), typeName.name());
    }
    return null;
  }

  /**
   * The parameters of the method {@code methodName}, {@code self} excluded, or {@code null} when
   * there is none of that name. With no {@code typeName} it is a method of the module {@code
   * target}; otherwise a static method that module defines on the type {@code typeName}. The module
   * being compiled is read from the IR the pass is given, any other from its module.
   */
  private static List<Parameter> methodParameters(
      Context ctx, BindingsMap.ModuleReference target, String typeName, String methodName) {
    var module = target.unsafeAsModule("resolver's module");
    if (module == null) {
      return null;
    }
    var ir = module.getName().equals(ctx.name()) ? ctx.ir() : module.getIr();
    if (ir == null) {
      return null;
    }
    for (var bind : ScalaConversions.asJava(ir.bindings())) {
      List<DefinitionArgument> args = null;
      Name.MethodReference ref = null;
      switch (bind) {
        case Method.Explicit m -> {
          ref = m.methodReference();
          args = lambdaArguments(m.body());
        }
        case Method.Binding b -> {
          ref = b.methodReference();
          args = ScalaConversions.asJava(b.arguments());
        }
        default -> {}
      }
      if (ref == null || !ref.methodName().name().equals(methodName)) {
        continue;
      }
      var pointer = ref.typePointer();
      if (typeName == null) {
        // A method with a type pointer is a type's, unless the pointer names the module itself. The
        // spelling cannot tell the two apart where a type has its module's name.
        if (pointer.isDefined() && !namesModule(pointer.get(), module)) {
          continue;
        }
      } else if (!pointer.isDefined()
          || !pointer.get().name().equals(typeName)
          || !isStatic(args)) {
        continue;
      } else if (!(bind instanceof Method.Explicit explicit && declaresWidget(explicit, ir))) {
        return null;
      }
      if (repeatsAName(args)) {
        return null;
      }
      var params = new ArrayList<Parameter>();
      for (var arg : args) {
        params.add(Parameter.of(arg, ir));
      }
      if (!params.isEmpty() && params.get(0).name().equals("self")) {
        params.remove(0);
      }
      return params;
    }
    return null;
  }

  /**
   * Whether a method of the module `scope` says it gives the standard library's {@code Widget}, on
   * its signature line or in front of its body. A type's method that does not may be any function
   * used as an annotation's value.
   */
  private static boolean declaresWidget(Method.Explicit method, Module scope) {
    var expr = method.body();
    if (signatureOf(method) instanceof Type.Function line && isWidget(line.result(), scope)
        || isWidget(signatureOf(method), scope)) {
      return true;
    }
    while (true) {
      if (isWidget(signatureOf(expr), scope)) {
        return true;
      }
      switch (expr) {
        case Type.Ascription ascription -> {
          return isWidget(ascription.signature(), scope);
        }
        case Function.Lambda lambda -> expr = lambda.body();
        case Application.Force force -> expr = force.target();
        case org.enso.compiler.core.ir.Expression.Block block when block.expressions().isEmpty() ->
            expr = block.returnValue();
        default -> {
          return false;
        }
      }
    }
  }

  private static Expression signatureOf(IR ir) {
    var meta = ir.passData().get(TypeSignatures$.MODULE$);
    return meta.isDefined() && meta.get() instanceof TypeSignatures.Signature signature
        ? signature.signature()
        : null;
  }

  private static boolean isWidget(Expression type, Module scope) {
    return type != null && isType(type, scope, WIDGET) == Matches.YES;
  }

  /** A static method takes a synthetic {@code self}; an instance method declares its own. */
  private static boolean isStatic(List<DefinitionArgument> arguments) {
    return !arguments.isEmpty()
        && arguments.get(0).name() instanceof Name.Self self
        && self.synthetic();
  }

  /**
   * The module being compiled.
   *
   * @param name its qualified name
   * @param ir its IR, as the pass sees it
   */
  private record Context(org.enso.pkg.QualifiedName name, Module ir) {}

  /** Whether a method's type pointer names `module` itself (a module method written `M.f`). */
  private static boolean namesModule(
      Name pointer, org.enso.compiler.context.CompilerContext.Module module) {
    var meta = pointer.passData().get(MethodDefinitions.INSTANCE);
    return meta.isDefined()
        && meta.get() instanceof BindingsMap.Resolution res
        && res.target() instanceof BindingsMap.ResolvedModule named
        && named.qualifiedName().equals(module.getName());
  }

  private static BindingsMap.ResolvedModuleMethod moduleMethodOf(Name.Literal name) {
    for (var pass : List.of(MethodCalls$.MODULE$, GlobalNames$.MODULE$)) {
      var meta = name.passData().get(pass);
      if (meta.isDefined()
          && meta.get() instanceof BindingsMap.Resolution res
          && res.target() instanceof BindingsMap.ResolvedModuleMethod method) {
        return method;
      }
    }
    return null;
  }
}
