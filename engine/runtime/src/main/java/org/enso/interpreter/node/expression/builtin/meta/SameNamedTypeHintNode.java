package org.enso.interpreter.node.expression.builtin.meta;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.dsl.AcceptsError;
import org.enso.interpreter.dsl.BuiltinMethod;
import org.enso.interpreter.node.expression.builtin.text.util.ExpectStringNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.data.Type;
import org.enso.interpreter.runtime.data.text.Text;

/**
 * Says where a method is that was not found on a module or a type of the same name, or gives {@code
 * Nothing} when that is not why it was not found.
 */
@BuiltinMethod(
    type = "Meta",
    name = "same_named_type_hint",
    description = "Explains a method missing from a module or a type of the same name.")
public class SameNamedTypeHintNode extends Node {
  private @Child ExpectStringNode expectStringNode = ExpectStringNode.build();

  Object execute(@AcceptsError Object target, Object name) {
    var ctx = EnsoContext.get(this);
    if (target instanceof Type type) {
      var hint = hint(type, expectStringNode.execute(name), ctx);
      if (hint != null) {
        return Text.create(hint);
      }
    }
    return ctx.getBuiltins().nothing();
  }

  @TruffleBoundary
  private static String hint(Type target, String name, EnsoContext ctx) {
    var scope = target.getDefinitionScope();
    var moduleType = scope.getAssociatedType();
    var simpleName = moduleType.getName();
    var sameNamed = scope.getType(simpleName, true);
    if (sameNamed == null) {
      return null;
    }
    var type = "`" + simpleName + "`";
    if (target == moduleType) {
      var isMemberOfType =
          sameNamed.getConstructors().containsKey(name)
              || scope.getMethodForType(sameNamed.getEigentype(), name) != null;
      return isMemberOfType
          ? type + " is the module here; the type is `" + simpleName + "." + simpleName + "`."
          : null;
    }
    if (target != sameNamed) {
      return null;
    }
    var moduleName = scope.getModule().getName();
    var notModule = type + " is the type here, not its module; ";
    if (name.equals(simpleName)) {
      return type + " is already the type here: write " + type + ".";
    }
    if (scope.getType(name, true) != null) {
      return notModule + "import `" + name + "` from `" + moduleName + "`.";
    }
    if (scope.getMethodForType(moduleType, name) != null) {
      return notModule
          + "`"
          + name
          + "` is a method of the module: import it with `from "
          + moduleName
          + " import "
          + name
          + "`.";
    }
    var submodule = moduleName.createChild(name).toString();
    if (ctx.getTopScope().getModule(submodule).isPresent()) {
      return notModule + "import the module `" + submodule + "`.";
    }
    return null;
  }
}
