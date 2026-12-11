package org.enso.compiler.suggestions

import org.enso.compiler.Compiler
import org.enso.compiler.context.CompilerContext
import org.enso.compiler.Implicits.AsMetadata
import org.enso.compiler.core.{ExternalID, IR}
import org.enso.compiler.core.ir.expression.{Application, Operator}
import org.enso.compiler.core.ir.{
  DefinitionArgument,
  Expression,
  Function,
  IdentifiedLocation,
  Location,
  Module,
  Name,
  Type
}
import org.enso.compiler.core.ir.module.scope.Definition
import org.enso.compiler.core.ir.module.scope.definition
import org.enso.compiler.core.ir.`type`
import org.enso.compiler.data.BindingsMap
import org.enso.compiler.pass.resolve.{
  DocumentationComments,
  GenericAnnotations,
  MethodDefinitions,
  TypeNames,
  TypeSignatures
}
import org.enso.pkg.QualifiedName
import org.enso.polyglot.Suggestion
import org.enso.polyglot.data.{Tree, TypeGraph}
import org.enso.text.buffer.Rope
import org.enso.text.editing.IndexedSource

import java.util.UUID
import scala.collection.mutable

/** Module that extracts [[Suggestion]] entries from the [[IR]].
  *
  * @param source the text source
  * @param typeGraph the type hierarchy
  * @param compiler the compiler instance
  * @tparam A the type of the text source
  */
final class SuggestionBuilder[A: IndexedSource](
  val source: A,
  val typeGraph: TypeGraph,
  val compiler: Compiler
) {

  import SuggestionBuilder._

  /** Build suggestions from the given `ir`.
    *
    * @param module the module name
    * @param ir the input `IR`
    * @return the tree of suggestion entries extracted from the given `IR`
    */
  def build(module: QualifiedName, ir: IR): Tree.Root[Suggestion] = {
    type TreeBuilder =
      mutable.Builder[Tree.Node[Suggestion], Vector[Tree.Node[Suggestion]]]

    locationsFitText =
      locationText.forall(text => ir.location.forall(_.end <= text.length))

    def go(tree: TreeBuilder, scope: Scope): Vector[Tree.Node[Suggestion]] = {
      if (scope.queue.isEmpty) {
        tree.result()
      } else {
        val ir = scope.queue.dequeue()
        val doc = ir
          .getMetadata(
            DocumentationComments,
            classOf[DocumentationComments.Doc]
          )
          .map(_.documentation)
        ir match {
          case tp: Definition.Type if tp.members().isEmpty =>
            val tpName = tp.name()
            val params = tp.params()
            val tpe =
              buildAtomType(module, tpName.name, tpName.name, params, doc)
            go(tree ++= Vector(Tree.Node(tpe, Vector())), scope)

          case tp: Definition.Type =>
            val tpName  = tp.name()
            val params  = tp.params()
            val members = tp.members()

            val tpe =
              buildAtomType(module, tpName.name, tpName.name, params, doc)
            val conses = members.collect {
              case data: Definition.Data if !data.isPrivate =>
                buildAtomConstructor(
                  module,
                  tpName.name,
                  data.name().name,
                  data.arguments,
                  data.annotations,
                  data
                    .getMetadata(
                      DocumentationComments,
                      classOf[DocumentationComments.Doc]
                    )
                    .map(_.documentation)
                )
            }
            val getters = members
              .filterNot(_.isPrivate)
              .flatMap(_.arguments)
              .filterNot { argument =>
                argument.name.name.startsWith(InternalPrefix) ||
                argument.name.name.endsWith(InternalSuffix)
              }
              .distinctBy(_.name.name)
              .map(buildGetter(module, tpName.name, _))

            val tpSuggestions = tpe +: conses ++: getters

            go(tree ++= tpSuggestions.map(Tree.Node(_, Vector())), scope)

          case m: definition.Method.Explicit
              if m.body().isInstanceOf[Function.Lambda] &&
              !m.isPrivate =>
            val typePtr       = m.methodReference().typePointer
            val methodName    = m.methodReference().methodName
            val lambda        = m.body()
            val args          = lambda.asInstanceOf[Function.Lambda].arguments()
            val body          = lambda.asInstanceOf[Function.Lambda].body()
            val typeSignature = ir.getMetadata(TypeSignatures)
            val annotations   = ir.getMetadata(GenericAnnotations)
            val (selfTypeOpt, isStatic) = typePtr match {
              case Some(typePtr) =>
                val selfType = typePtr
                  .getMetadata(
                    MethodDefinitions.INSTANCE,
                    classOf[BindingsMap.Resolution]
                  )
                  .map(_.target.qualifiedName)
                selfType -> m.isStatic
              case None =>
                Some(module) -> true
            }
            val methodOpt = selfTypeOpt.map { selfType =>
              buildMethod(
                body.getExternalId,
                module,
                methodName.name,
                selfType,
                isStatic,
                args,
                doc,
                typeSignature,
                annotations,
                MethodType.Defined
              )
            }
            val subforest = go(
              Vector.newBuilder,
              Scope(body.children, body.location)
            )
            go(tree ++= methodOpt.map(Tree.Node(_, subforest)), scope)

          case conversionMeth: definition.Method.Conversion
              if conversionMeth
                .body()
                .isInstanceOf[Function.Lambda] && !conversionMeth.isPrivate =>
            val lambda  = conversionMeth.body()
            val typePtr = conversionMeth.methodReference().typePointer
            val body    = lambda.asInstanceOf[Function.Lambda].body()
            val args    = lambda.asInstanceOf[Function.Lambda].arguments()
            val selfType = typePtr.flatMap { typePointer =>
              typePointer
                .getMetadata(
                  MethodDefinitions.INSTANCE,
                  classOf[BindingsMap.Resolution]
                )
                .map(_.target.qualifiedName)
            }
            val conversion = buildConversion(
              body.getExternalId,
              module,
              selfType,
              args,
              doc
            )
            go(tree += Tree.Node(conversion, Vector()), scope)

          case bind: Expression.Binding
              if bind
                .expression()
                .isInstanceOf[Function.Lambda] && bind
                .name()
                .location
                .isDefined =>
            val body = bind.expression().asInstanceOf[Function.Lambda].body()
            val args = bind
              .expression()
              .asInstanceOf[Function.Lambda]
              .arguments()
            val typeSignature = ir.getMetadata(TypeSignatures)
            val function = buildFunction(
              body.getExternalId,
              module,
              bind.name(),
              args,
              scope.location.get,
              doc,
              typeSignature
            )
            val subforest = go(
              Vector.newBuilder,
              Scope(body.children, body.location)
            )
            go(tree += Tree.Node(function, subforest), scope)

          case bind: Expression.Binding if bind.name.location.isDefined =>
            val typeSignature = ir.getMetadata(TypeSignatures)
            val local = buildLocal(
              bind.expression().getExternalId,
              module,
              bind.name.name,
              scope.location.get,
              doc,
              typeSignature
            )
            val subforest = go(
              Vector.newBuilder,
              Scope(bind.expression().children, bind.expression().location)
            )
            go(tree += Tree.Node(local, subforest), scope)

          case _ =>
            go(tree, scope)
        }
      }
    }

    ir match {
      case module: Module if module.isPrivate =>
        Tree.Root(Vector())
      case _ =>
        val builder: TreeBuilder = Vector.newBuilder
        builder += Tree.Node(
          buildModule(
            module,
            ir.getMetadata(
              DocumentationComments,
              classOf[DocumentationComments.Doc]
            ).map(_.documentation)
          ),
          Vector()
        )

        Tree.Root(
          go(builder, Scope(ir.children, ir.location))
        )
    }
  }

  /** Build a method suggestion. */
  private def buildMethod(
    externalId: Option[UUID @ExternalID],
    module: QualifiedName,
    name: String,
    selfType: QualifiedName,
    isStatic: Boolean,
    args: Seq[DefinitionArgument],
    doc: Option[String],
    typeSignature: Option[TypeSignatures.Metadata],
    genericAnnotations: Option[GenericAnnotations.Metadata],
    methodType: MethodType
  ): Suggestion.Method = {
    val typeSig = buildTypeSignatureFromMetadata(typeSignature)
    val (methodArgs, returnTypeDef) =
      buildMethodArguments(args, typeSig, selfType, isStatic)
    val annotations =
      genericAnnotations.map(buildAnnotationsFromMetadata).getOrElse(Seq())
    methodType match {
      case MethodType.Getter =>
        Suggestion.Getter(
          externalId    = externalId,
          module        = module.toString,
          name          = name,
          arguments     = methodArgs,
          selfType      = selfType.toString,
          returnType    = buildReturnType(returnTypeDef),
          documentation = doc,
          annotations   = annotations
        )
      case MethodType.Defined =>
        Suggestion.DefinedMethod(
          externalId    = externalId,
          module        = module.toString,
          name          = name,
          arguments     = methodArgs,
          selfType      = selfType.toString,
          returnType    = buildReturnType(returnTypeDef),
          isStatic      = isStatic,
          documentation = doc,
          annotations   = annotations
        )
    }
  }

  /** Build a conversion suggestion. */
  private def buildConversion(
    externalId: Option[UUID @ExternalID],
    module: QualifiedName,
    selfType: Option[QualifiedName],
    args: Seq[DefinitionArgument],
    doc: Option[String]
  ): Suggestion.Conversion = {
    val methodArgs =
      args.map { arg =>
        buildTypeSignatureFromMetadata(
          arg.getMetadata(TypeSignatures)
        ).headOption
          .map(buildTypedArgument(arg, _))
          .getOrElse(buildArgument(arg))
      }.tail

    Suggestion.Conversion(
      externalId    = externalId,
      module        = module.toString,
      arguments     = methodArgs,
      selfType      = selfType.fold(Any)(_.toString),
      returnType    = selfType.fold(Any)(_.toString),
      documentation = doc
    )
  }

  /** Build a function suggestion. */
  private def buildFunction(
    externalId: Option[UUID @ExternalID],
    module: QualifiedName,
    name: Name,
    args: Seq[DefinitionArgument],
    location: Location,
    doc: Option[String],
    typeSignature: Option[TypeSignatures.Metadata]
  ): Suggestion.Function = {
    val typeSig = buildTypeSignatureFromMetadata(typeSignature)
    val (methodArgs, returnTypeDef) =
      buildFunctionArguments(args, typeSig)
    Suggestion.Function(
      externalId    = externalId,
      module        = module.toString,
      name          = name.name,
      arguments     = methodArgs,
      returnType    = buildReturnType(returnTypeDef),
      scope         = buildScope(location),
      documentation = doc
    )
  }

  /** Build a local suggestion. */
  private def buildLocal(
    externalId: Option[UUID @ExternalID],
    module: QualifiedName,
    name: String,
    location: Location,
    doc: Option[String],
    typeSignature: Option[TypeSignatures.Metadata]
  ): Suggestion.Local = {
    val typeSig = buildTypeSignatureFromMetadata(
      typeSignature,
      deconstructFunctionType = false
    )
    val (_, returnTypeDef) = buildFunctionArguments(Seq(), typeSig)
    Suggestion.Local(
      externalId    = externalId,
      module        = module.toString,
      name          = name,
      returnType    = buildReturnType(returnTypeDef),
      scope         = buildScope(location),
      documentation = doc
    )
  }

  /** Build an atom suggestion representing a module. */
  private def buildModule(
    module: QualifiedName,
    doc: Option[String]
  ): Suggestion =
    Suggestion.Module(
      module        = module.toString,
      documentation = doc
    )

  /** Build a type suggestion. */
  private def buildAtomType(
    module: QualifiedName,
    tp: String,
    name: String,
    params: Seq[DefinitionArgument],
    doc: Option[String]
  ): Suggestion.Type = {
    val qualifiedName = module.createChild(tp).toString
    val parentType    = typeGraph.getDirectParents(qualifiedName).headOption
    Suggestion.Type(
      externalId    = None,
      module        = module.toString,
      name          = name,
      params        = params.map(buildArgument),
      returnType    = qualifiedName,
      parentType    = parentType,
      documentation = doc
    )
  }

  /** Build an atom constructor. */
  private def buildAtomConstructor(
    module: QualifiedName,
    tp: String,
    name: String,
    arguments: Seq[DefinitionArgument],
    genericAnnotations: Seq[Name.GenericAnnotation],
    doc: Option[String]
  ): Suggestion.Constructor =
    Suggestion.Constructor(
      externalId    = None,
      module        = module.toString,
      name          = name,
      arguments     = arguments.map(buildArgument),
      returnType    = module.createChild(tp).toString,
      documentation = doc,
      annotations   = genericAnnotations.map(_.name)
    )

  /** Build getter methods from atom arguments. */
  private def buildGetter(
    module: QualifiedName,
    typeName: String,
    argument: DefinitionArgument
  ): Suggestion = {
    val getterName = argument.name.name
    val thisArg = DefinitionArgument.Specified
      .builder()
      .name(Name.Self.builder().build())
      .suspended(false)
      .build()
    buildMethod(
      externalId         = None,
      module             = module,
      name               = getterName,
      selfType           = module.createChild(typeName),
      isStatic           = false,
      args               = Seq(thisArg),
      doc                = None,
      typeSignature      = argument.name.getMetadata(TypeSignatures),
      genericAnnotations = None,
      methodType         = MethodType.Getter
    )
  }

  /** Build a [[TypeArg]] from the resolved type name.
    *
    * @param resolvedName the resolved type name
    * @return the corresponding type argument
    */
  private def buildResolvedTypeName(
    resolvedName: BindingsMap.ResolvedName
  ): TypeArg =
    resolvedName match {
      case tp: BindingsMap.ResolvedType =>
        tp.getVariants.size match {
          case 0 =>
            val isBuiltinTypeWithValues =
              tp.tp.builtinType &&
              compiler.context.typeContainsValues(tp.tp.name)
            if (isBuiltinTypeWithValues) {
              TypeArg.Sum(Some(tp.qualifiedName), Seq())
            } else {
              TypeArg.Sum(
                Some(tp.qualifiedName),
                Seq(TypeArg.TypeDef(tp.qualifiedName))
              )
            }

          case 1 =>
            TypeArg.Sum(Some(tp.qualifiedName), Seq())

          case _ =>
            TypeArg.Sum(
              Some(tp.qualifiedName),
              tp.getVariants.map(r => TypeArg.Value(r.qualifiedName))
            )
        }
      case _: BindingsMap.ResolvedName =>
        TypeArg.Value(resolvedName.qualifiedName)
    }

  /** Build annotations from metadata. */
  private def buildAnnotationsFromMetadata(
    genericAnnotations: GenericAnnotations.Metadata
  ): Seq[String] =
    genericAnnotations.annotations.map(_.name)

  /** Build type signature from the ir metadata.
    *
    * @param typeSignature the type signature metadata
    * @return the list of type arguments
    */
  private def buildTypeSignatureFromMetadata(
    typeSignature: Option[TypeSignatures.Metadata],
    deconstructFunctionType: Boolean = true
  ): Vector[TypeArg] =
    typeSignature match {
      case Some(TypeSignatures.Signature(typeExpr, _)) =>
        buildTypeSignature(typeExpr) match {
          case fn: TypeArg.Function if deconstructFunctionType =>
            fn.arguments :+ fn.result
          case tpe =>
            Vector(tpe)
        }
      case None => Vector()
    }

  /** Build type signature from the type expression.
    *
    * @param typeExpr the type signature expression
    * @return reconstructed type signature
    */
  private def buildTypeSignature(
    typeExpr: Expression
  ): TypeArg = {
    def go(expr: Expression): TypeArg = expr match {
      case fn: Type.Function =>
        // Note [Named Parameters In Function Types].
        val params = fn.args.zipWithIndex.map { case (param, i) =>
          val tpe = go(param)
          fn.labelOf(i).map(TypeArg.Named(_, tpe)).getOrElse(tpe)
        }
        TypeArg.Function(params.toVector, go(fn.result))
      case union: `type`.Set.Union =>
        TypeArg.Sum(None, union.operands.map(go))
      case inter: `type`.Set.Intersection =>
        TypeArg.Binary(
          go(inter.left),
          go(inter.right),
          `type`.Set.Intersection.NAME
        )
      case app: Application.Prefix =>
        TypeArg.Application(
          go(app.function),
          app.arguments.map(c => go(c.value)).toVector
        )
      case bin: Operator.Binary =>
        TypeArg.Binary(
          go(bin.left.value),
          go(bin.right.value),
          bin.operator.name
        )
      case tpeError: Type.Error =>
        buildTypeSignature(tpeError.typed)
      case tname: Name =>
        tname
          .getMetadata(TypeNames, classOf[TypeNames.Metadata])
          .map { resolution =>
            // See Note [Eigentype References] in EigentypeReference.java.
            // `X.type` is the type object's type, reported as `….X.type`,
            // never as X.
            if (resolution.isEigentype) TypeArg.Value(resolution.referencedName)
            else buildResolvedTypeName(resolution.target)
          }
          .getOrElse(TypeArg.Value(QualifiedName.simpleName(tname.name)))

      case _ =>
        TypeArg.Value(QualifiedName.fromString(Any))
    }
    go(typeExpr)
  }

  /** Build arguments of a method.
    *
    * @param vargs the list of value arguments
    * @param targs the list of type arguments
    * @param selfType the self type of a method
    * @param isStatic is the method static
    * @return the list of arguments with a method return type
    */
  private def buildMethodArguments(
    vargs: Seq[DefinitionArgument],
    targs: Seq[TypeArg],
    selfType: QualifiedName,
    isStatic: Boolean
  ): (Seq[Suggestion.Argument], Option[TypeArg]) = {
    @scala.annotation.tailrec
    def go(
      vargs: Seq[DefinitionArgument],
      targs: Seq[TypeArg],
      acc: Vector[Suggestion.Argument]
    ): (Vector[Suggestion.Argument], Option[TypeArg]) =
      if (vargs.isEmpty) {
        (acc, remainingType(targs))
      } else {
        vargs match {
          case (defArg: DefinitionArgument.Specified) +: vtail
              if defArg.name().isInstanceOf[Name.Self] =>
            if (isStatic) {
              go(vtail, targs, acc)
            } else {
              val thisArg = Suggestion.Argument(
                name         = defArg.name.name,
                reprType     = selfType.toString,
                isSuspended  = defArg.suspended,
                hasDefault   = defArg.defaultValue.isDefined,
                defaultValue = defArg.defaultValue.map(buildDefaultValue)
              )
              go(vtail, targs, acc :+ thisArg)
            }
          case varg +: vtail =>
            targs match {
              case targ +: ttail =>
                go(vtail, ttail, acc :+ buildTypedArgument(varg, targ))
              case _ =>
                go(vtail, targs, acc :+ buildArgument(varg))
            }
        }
      }

    go(vargs, targs, Vector())
  }

  /** Build arguments of a function.
    *
    * @param vargs the list of value arguments
    * @param targs the list of type arguments
    * @return the list of arguments with a function return type
    */
  private def buildFunctionArguments(
    vargs: Seq[DefinitionArgument],
    targs: Seq[TypeArg]
  ): (Seq[Suggestion.Argument], Option[TypeArg]) = {
    @scala.annotation.tailrec
    def go(
      vargs: Seq[DefinitionArgument],
      targs: Seq[TypeArg],
      acc: Vector[Suggestion.Argument]
    ): (Seq[Suggestion.Argument], Option[TypeArg]) =
      if (vargs.isEmpty) {
        (acc, remainingType(targs))
      } else {
        vargs match {
          case varg +: vtail =>
            targs match {
              case targ +: ttail =>
                go(vtail, ttail, acc :+ buildTypedArgument(varg, targ))
              case _ =>
                go(vtail, targs, acc :+ buildArgument(varg))
            }
        }
      }

    go(vargs, targs, Vector())
  }

  /** The type a function returns once its arguments have taken theirs from
    * its signature: the signature's last type, or, when the function returns
    * a function, the rest of the signature as a function type, labels and
    * all. `make : Integer -> ((item : Integer) -> Integer)` with one argument
    * returns `(item : Integer) -> Integer`.
    *
    * @param targs the types the arguments did not take
    */
  private def remainingType(targs: Seq[TypeArg]): Option[TypeArg] =
    targs match {
      case Seq()       => None
      case Seq(single) => Some(single)
      case _           => Some(TypeArg.Function(targs.init.toVector, targs.last))
    }

  /** Build suggestion argument from a typed definition.
    *
    * @param varg the value argument
    * @param labelledTarg the type argument, a label dropped
    * @return the suggestion argument
    */
  private def buildTypedArgument(
    varg: DefinitionArgument,
    labelledTarg: TypeArg
  ): Suggestion.Argument = {
    // An argument has a name of its own: the label its signature gives the
    // parameter is not part of its type.
    val targ = TypeArg.unnamed(labelledTarg)
    Suggestion.Argument(
      name         = varg.name.name,
      reprType     = buildTypeArgumentName(targ),
      isSuspended  = varg.suspended,
      hasDefault   = varg.defaultValue.isDefined,
      defaultValue = varg.defaultValue.map(buildDefaultValue),
      tagValues    = buildTagValues(targ, varg.ascribedType.nonEmpty)
    )
  }

  /** Build tag values of type argument.
    *
    * @param targ the type argument
    * @param hasTypeAscription if the type ascription was used in type definition
    * @return the list of tag values
    */
  private def buildTagValues(
    targ: TypeArg,
    hasTypeAscription: Boolean
  ): Option[Seq[String]] = {
    def mkUnqualified(name: QualifiedName): Identifier =
      Identifier.Unqualified(name.item)
    def mkQualified(name: QualifiedName): Identifier =
      Identifier.Qualified(name)
    def mkAutoScopeCall(identifier: Identifier): String =
      identifier match {
        case Identifier.Qualified(name)      => name.toString
        case Identifier.Unqualified("True")  => "True"
        case Identifier.Unqualified("False") => "False"
        case Identifier.Unqualified(name)    => s"..$name"
      }
    def mkCall(identifier: Identifier): String =
      identifier match {
        case Identifier.Qualified(name)   => name.toString
        case Identifier.Unqualified(name) => name
      }

    def go(arg: TypeArg, useAutoScope: Boolean): Seq[Identifier] = arg match {
      case TypeArg.Sum(_, List()) => Seq()
      case TypeArg.Sum(_, variants) =>
        variants.flatMap(go(_, useAutoScope))
      case TypeArg.Value(n) =>
        Seq(if (useAutoScope) mkUnqualified(n) else mkQualified(n))
      case TypeArg.TypeDef(n) =>
        Seq(mkQualified(n))
      case _ => Seq()
    }

    targ match {
      case s: TypeArg.Sum =>
        val tagItems = go(s, hasTypeAscription)
        val canUseAutoScope =
          hasTypeAscription && tagItems.distinct.length == tagItems.length
        val tagValues =
          if (canUseAutoScope) tagItems.map(mkAutoScopeCall)
          else go(s, useAutoScope = false).map(mkCall)
        Option.unless(tagValues.isEmpty)(tagValues)
      case _ => None

    }
  }

  /** Build the name of type argument.
    *
    * @param targ the type argument
    * @return the name of type argument
    */
  private def buildTypeArgumentName(targ: TypeArg): String = {
    def go(targ: TypeArg, level: Int): String =
      targ match {
        case TypeArg.Value(name)   => name.toString
        case TypeArg.TypeDef(name) => name.toString
        // The parentheses delimit the parameter, so its type needs none.
        case TypeArg.Named(name, tpe) => s"($name : ${go(tpe, 0)})"
        case TypeArg.Function(args, ret) =>
          val types    = args :+ ret
          val typeList = types.map(go(_, level + 1))
          if (level > 0) typeList.mkString("(", " -> ", ")")
          else typeList.mkString(" -> ")
        case TypeArg.Binary(l, r, op) =>
          // A nested sum, or a binary of another operator, would read
          // ambiguously without brackets: `(A | B) & C`. A left-nested binary
          // of the same operator is just a chain: `A & B & C`.
          def operand(t: TypeArg, isLeft: Boolean): String =
            t match {
              case TypeArg.Sum(None, vs) if vs.size > 1 =>
                s"(${go(t, level + 1)})"
              case TypeArg.Binary(_, _, op2) if op2 != op || !isLeft =>
                s"(${go(t, level + 1)})"
              case _ => go(t, level + 1)
            }
          s"${operand(l, isLeft = true)} $op ${operand(r, isLeft = false)}"
        case TypeArg.Application(fun, args) =>
          // An operand that is a union or a binary keeps its brackets:
          // `Vector (Text | Integer)`, not `Vector Text | Integer`. A function
          // type or an application brackets itself below level 0.
          def operand(t: TypeArg): String =
            t match {
              case TypeArg.Sum(None, vs) if vs.size > 1 =>
                s"(${go(t, level + 1)})"
              case _: TypeArg.Binary => s"(${go(t, level + 1)})"
              case _                 => go(t, level + 1)
            }
          val funText  = go(fun, level)
          val argsList = args.map(operand).mkString(" ")
          val typeName = s"$funText $argsList"
          if (level > 0) s"($typeName)" else typeName
        case TypeArg.Sum(Some(n), _) => n.toString
        case TypeArg.Sum(None, variants) =>
          variants
            .map {
              case b: TypeArg.Binary => s"(${go(b, level + 1)})"
              case v                 => go(v, level + 1)
            }
            .mkString(" | ")
      }

    go(targ, 0)
  }

  /** Build suggestion argument from an untyped definition.
    *
    * @param arg the value argument
    * @return the suggestion argument
    */
  private def buildArgument(arg: DefinitionArgument): Suggestion.Argument = {
    buildTypeSignatureFromMetadata(
      arg.getMetadata(TypeSignatures),
      deconstructFunctionType = false
    ) match {
      case Vector(targ) =>
        buildTypedArgument(arg, targ)
      case _ =>
        Suggestion.Argument(
          name         = arg.name.name,
          reprType     = Any,
          isSuspended  = arg.suspended,
          hasDefault   = arg.defaultValue.isDefined,
          defaultValue = arg.defaultValue.map(buildDefaultValue)
        )
    }
  }

  /** Build return type from the type definition.
    *
    * @param typeDef the type definition
    * @return the type name
    */
  private def buildReturnType(typeDef: Option[TypeArg]): String =
    typeDef.map(buildTypeArgumentName).getOrElse(Any)

  /** The module text the IR locations index. The parser's locations are
    * UTF-16 offsets into the raw text, line endings included, so the text is
    * used as given. `None` unless the builder was given a `CharSequence` or a
    * `Rope`.
    */
  private lazy val locationText: Option[String] =
    (source: Any) match {
      case chars: CharSequence => Some(chars.toString)
      case rope: Rope          => Some(rope.toString)
      case _                   => None
    }

  /** Whether the locations of the IR being built fit the text. The builder is
    * handed the text and the IR separately, so a pair that has drifted apart
    * (a stale source, an IR of another version) is detected where it is
    * cheap to: the IR must not reach past the end of the text.
    */
  private var locationsFitText: Boolean = true

  /** Build argument default value from the expression.
    *
    * The default is reproduced as the source text the expression was parsed
    * from, collapsed to one line. The IR's `showCode` is a debugging format
    * that writes applications as `((f) args)`, so when the text cannot be used
    * (the expression has no location, or the locations do not fit the text) it
    * is rendered by [[SuggestionBuilder.renderCode]].
    *
    * @param expr the argument expression
    * @return the argument default value
    */
  private def buildDefaultValue(expr: IR): String = {
    val fromSource = for {
      loc  <- expr.location
      text <- locationText if locationsFitText
      if 0 <= loc.start && loc.start < loc.end && loc.end <= text.length
    } yield text.substring(loc.start, loc.end)
    fromSource
      .map(collapseLines)
      .getOrElse(renderCode(expr))
  }

  /** Build scope from the location. */
  private def buildScope(location: Location): Suggestion.Scope =
    Suggestion.Scope(toPosition(location.start), toPosition(location.end))

  /** Convert absolute position index to the relative position of a suggestion.
    *
    * @param index the absolute position in the source
    * @return the relative position
    */
  private def toPosition(index: Int): Suggestion.Position = {
    val pos = IndexedSource[A].toPosition(index, source)
    Suggestion.Position(pos.line, pos.character)
  }
}

object SuggestionBuilder {

  /** Put a possibly multi-line piece of source on one line: each line is
    * trimmed and the lines are joined with a space.
    */
  def collapseLines(text: String): String =
    if (!text.exists(c => c == '\n' || c == '\r')) text
    else
      text.linesIterator.map(_.trim).filter(_.nonEmpty).mkString(" ")

  /** Render an expression that has no source text to slice, in a readable
    * form: an application as `f x y` rather than the debug `((f) x y)`.
    */
  def renderCode(expr: IR): String =
    expr match {
      case app: Application.Prefix =>
        val args = app.arguments.map { arg =>
          val value = arg.value match {
            case nested @ (_: Application.Prefix | _: Operator.Binary) =>
              s"(${renderCode(nested)})"
            case other => renderCode(other)
          }
          arg.name.map(n => s"${n.name}=$value").getOrElse(value)
        }
        (renderCode(app.function) +: args).mkString(" ")
      case bin: Operator.Binary =>
        s"${renderCode(bin.left.value)} ${bin.operator.name} ${renderCode(bin.right.value)}"
      case other => other.showCode()
    }

  /** Creates the suggestion builder for a module.
    *
    * @param module the module to index
    * @param typeGraph the type hierarchy
    * @param compiler the compiler instance
    * @return the suggestions builder for the module
    */
  def apply(
    module: CompilerContext.Module,
    typeGraph: TypeGraph,
    compiler: Compiler
  ): SuggestionBuilder[CharSequence] =
    SuggestionBuilder(module.getCharacters, typeGraph, compiler)

  /** Create the suggestion builder.
    *
    * @param source the text source
    * @param typeGraph the type hierarchy
    * @param compiler the compiler instance
    * @tparam A the type of the text source
    */
  def apply[A: IndexedSource](
    source: A,
    typeGraph: TypeGraph,
    compiler: Compiler
  ): SuggestionBuilder[A] =
    new SuggestionBuilder[A](source, typeGraph, compiler)

  /** A single level of an `IR`.
    *
    * @param queue the nodes in the scope
    * @param location the scope location
    */
  private case class Scope(queue: mutable.Queue[IR], location: Option[Location])

  private object Scope {

    /** Create new scope from the list of items.
      *
      * @param items the list of IR nodes
      * @param location the identified IR location
      * @return new scope
      */
    def apply(items: Seq[IR], location: Option[IdentifiedLocation]): Scope =
      new Scope(mutable.Queue(items: _*), location.map(_.location))
  }

  /** The base trait for argument types. */
  sealed private trait TypeArg
  private object TypeArg {

    /** A sum type – one of many possible options.
      * @param name the qualified name of the type.
      * @param variants the qualified names of constituent atoms.
      */
    case class Sum(name: Option[QualifiedName], variants: Seq[TypeArg])
        extends TypeArg

    /** Type with the name, like `A`.
      *
      * @param name the name of the type
      */
    case class Value(name: QualifiedName) extends TypeArg

    /** Type definition without constructors, like `type A`.
      *
      * @param name the name of the type
      */
    case class TypeDef(name: QualifiedName) extends TypeArg

    /** Function type, like `A -> A`.
      *
      * @param arguments the list of types defining the function
      */
    case class Function(arguments: Vector[TypeArg], result: TypeArg)
        extends TypeArg

    /** A labelled parameter of a function type, like `(item : A)`: Note
      * [Named Parameters In Function Types].
      *
      * @param name the parameter's label, descriptive only
      * @param tpe the parameter's type
      */
    case class Named(name: String, tpe: TypeArg) extends TypeArg

    /** The type of a parameter, without its label. */
    def unnamed(targ: TypeArg): TypeArg =
      targ match {
        case Named(_, tpe) => tpe
        case other         => other
      }

    /** Binary operator, like `A | B`
      *
      * @param left the left hand side of a binary operator
      * @param right the right hand side of a binary operator
      * @param operator the binary operator
      */
    case class Binary(left: TypeArg, right: TypeArg, operator: String)
        extends TypeArg

    /** Function application, like `Either A B`.
      *
      * @param function the function type
      * @param arguments the list of argument types
      */
    case class Application(
      function: TypeArg,
      arguments: Vector[TypeArg]
    ) extends TypeArg
  }

  /** Base trait for method types. */
  sealed private trait MethodType
  private object MethodType {
    case object Getter  extends MethodType
    case object Defined extends MethodType
  }

  sealed private trait Identifier
  private object Identifier {
    case class Qualified(name: QualifiedName) extends Identifier
    case class Unqualified(name: String)      extends Identifier
  }
  val Any: String = "Standard.Base.Any.Any"

  private val InternalSuffix = "_internal"
  private val InternalPrefix = "internal_"

}
