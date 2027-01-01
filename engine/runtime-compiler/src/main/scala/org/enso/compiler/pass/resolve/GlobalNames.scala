package org.enso.compiler.pass.resolve

import org.enso.compiler.PackageRepository
import org.enso.compiler.context.{FreshNameSupply, InlineContext, ModuleContext}
import org.enso.compiler.Implicits.AsMetadata
import org.enso.compiler.core.IR
import org.enso.compiler.core.ir.{
  CallArgument,
  DefinitionArgument,
  Expression,
  Module,
  Name,
  Type
}
import org.enso.compiler.core.ir.module.scope.Definition
import org.enso.compiler.core.ir.module.scope.definition
import org.enso.compiler.core.ir.MetadataStorage.MetadataPair
import org.enso.compiler.core.ir.expression.errors
import org.enso.compiler.data.BindingsMap
import org.enso.compiler.data.BindingsMap.{
  Resolution,
  ResolutionNotFound,
  ResolvedExtensionMethod,
  ResolvedModule,
  ResolvedModuleMethod
}
import org.enso.compiler.core.CompilerError
import org.enso.compiler.core.ConstantsNames
import org.enso.compiler.core.ir.expression.Application
import org.enso.compiler.pass.IRPass
import org.enso.compiler.pass.analyse.{AliasAnalysis, BindingAnalysis}
import org.enso.compiler.pass.analyse.alias.{AliasMetadata => AliasInfo}

/** Resolves name occurences in non-pattern contexts.
  *
  * 1. Attaches resolution metadata to encountered constructors, modules,
  *    and polygot symbols.
  * 2. Desugars encountered method references into proper applications.
  * 3. Resolves qualified calls to constructors, i.e. a call of the form
  *    `KnownModule.consName a b c` is transformed into `KnownCons a b c`,
  *    if `consName` refers to a constructor and `KnownModule` was successfully
  *    resolved to a module.
  * 4. Reports what is asked of a type but only held by its module. See Note
  *    [A Type Named Like Its Module Is Only The Type].
  */
case object GlobalNames extends IRPass {

  /** The type of the metadata object that the pass writes to the IR. */
  override type Metadata = BindingsMap.Resolution

  /** The type of configuration for the pass. */
  override type Config = IRPass.Configuration.Default

  /** The passes that this pass depends _directly_ on to run. */
  override lazy val precursorPasses: Seq[IRPass] =
    Seq(AliasAnalysis, BindingAnalysis, FullyQualifiedNames)

  /** The passes that are invalidated by running this pass. */
  override lazy val invalidatedPasses: Seq[IRPass] = Seq(AliasAnalysis)

  /** Executes the pass on the provided `ir`, and returns a possibly transformed
    * or annotated version of `ir`.
    *
    * @param ir            the Enso IR to process
    * @param moduleContext a context object that contains the information needed
    *                      to process a module
    * @return `ir`, possibly having made transformations or annotations to that
    *         IR.
    */
  override def runModule(
    ir: Module,
    moduleContext: ModuleContext
  ): Module = {
    val scopeMap = ir.unsafeGetMetadata[BindingAnalysis.Metadata](
      BindingAnalysis,
      "No binding analysis on the module"
    )
    val freshNameSupply = moduleContext.freshNameSupply.getOrElse(
      throw new CompilerError(
        "No fresh name supply passed to GlobalNames resolver."
      )
    )
    implicit val packages: Option[PackageRepository] = moduleContext.pkgRepo
    val new_bindings =
      ir.bindings.map(processModuleDefinition(_, scopeMap, freshNameSupply))
    ir.copyWithBindings(new_bindings)
  }

  /** Executes the pass on the provided `ir`, and returns a possibly transformed
    * or annotated version of `ir` in an inline context.
    *
    * @param ir            the Enso IR to process
    * @param inlineContext a context object that contains the information needed
    *                      for inline evaluation
    * @return `ir`, possibly having made transformations or annotations to that
    *         IR.
    */
  override def runExpression(
    ir: Expression,
    inlineContext: InlineContext
  ): Expression = {
    val scopeMap = inlineContext.bindingsAnalysis()
    val freshNameSupply = inlineContext.freshNameSupply.getOrElse(
      throw new CompilerError(
        "No fresh name supply passed to UppercaseNames resolver."
      )
    )
    processExpression(ir, scopeMap, List(), freshNameSupply, None)(
      inlineContext.pkgRepo
    )
  }

  /** @inheritdoc */

  private def processModuleDefinition(
    moduleDefinition: Definition,
    bindings: BindingsMap,
    freshNameSupply: FreshNameSupply
  )(implicit packages: Option[PackageRepository]): Definition = {
    moduleDefinition match {
      case asc: Type.Ascription => asc
      case method: definition.Method =>
        val resolution = method.methodReference.typePointer.flatMap(
          _.getMetadata(
            MethodDefinitions.INSTANCE,
            classOf[BindingsMap.Resolution]
          )
        )
        method.mapExpressions(
          processExpression(_, bindings, List(), freshNameSupply, resolution)
        )
      case tp: Definition.Type =>
        tp.copyWithMembers(
          tp.members.map(
            _.mapExpressions { expr =>
              val selfTypeResolution =
                bindings.resolveName(tp.name.name) match {
                  case Right(List(resolvedName)) =>
                    Some(Resolution(resolvedName))
                  case _ => None
                }
              processExpression(
                expr,
                bindings,
                tp.params,
                freshNameSupply,
                selfTypeResolution
              )
            }
          )
        )

      case a =>
        a.mapExpressions(
          processExpression(_, bindings, List(), freshNameSupply, None)
        )
    }
  }

  private def processExpression(
    ir: Expression,
    bindings: BindingsMap,
    params: List[DefinitionArgument],
    freshNameSupply: FreshNameSupply,
    selfTypeResolution: Option[Resolution],
    isInsideApplication: Boolean = false
  )(implicit packages: Option[PackageRepository]): Expression = {
    ir.transformExpressions {
      case selfTp: Name.SelfType =>
        selfTypeResolution
          .map(res => selfTp.updateMetadata(new MetadataPair(this, res)))
          .getOrElse(
            errors.Resolution.create(
              selfTp,
              new errors.Resolution.ResolverError(ResolutionNotFound)
            )
          )
      case lit: Name.Literal =>
        if (params.exists(p => p.name.name == lit.name)) {
          lit
        } else {
          lit.getMetadata(
            FullyQualifiedNames,
            classOf[FullyQualifiedNames.Metadata]
          ) match {
            case Some(
                  FullyQualifiedNames.FQNResolution(
                    FullyQualifiedNames.ResolvedModule(modRef)
                  )
                ) =>
              lit.updateMetadata(
                new MetadataPair(this, Resolution(ResolvedModule(modRef)))
              )
            case _ =>
              if (hasAliasMeta(lit) && !lit.isMethod && !isLocalVar(lit)) {
                val resolution = bindings.resolveName(lit.name)
                resolution match {
                  case Left(error) =>
                    errors.Resolution.create(
                      lit,
                      new errors.Resolution.ResolverError(error)
                    )
                  case Right(values)
                      if values.exists(_.isInstanceOf[ResolvedModuleMethod]) =>
                    val resolvedModuleMethod = values.collectFirst {
                      case r: ResolvedModuleMethod => r
                    }.get
                    if (isInsideApplication) {
                      lit.updateMetadata(
                        new MetadataPair(
                          this,
                          BindingsMap.Resolution(resolvedModuleMethod)
                        )
                      )
                    } else {
                      val self = freshNameSupply
                        .newName()
                        .updateMetadata(
                          new MetadataPair(
                            this,
                            BindingsMap.Resolution(
                              BindingsMap
                                .ResolvedModule(resolvedModuleMethod.module)
                            )
                          )
                        )
                      // The synthetic applications gets the location so that instrumentation
                      // identifies the node correctly
                      val fun = lit
                        .copyBuilder()
                        .name(resolvedModuleMethod.method.name)
                        .location(null)
                        .build()

                      val app = Application.Prefix
                        .builder()
                        .function(fun)
                        .arguments(
                          List(
                            CallArgument.Specified
                              .builder()
                              .name(None)
                              .value(self)
                              .isSynthetic(true)
                              .build()
                          )
                        )
                        .hasDefaultsSuspended(false)
                        .location(lit.identifiedLocation)
                        .build()
                      fun
                        .getMetadata(
                          ExpressionAnnotations,
                          classOf[ExpressionAnnotations.Metadata]
                        )
                        .foreach(annotationsMeta =>
                          app.updateMetadata(
                            new MetadataPair(
                              ExpressionAnnotations,
                              annotationsMeta
                            )
                          )
                        )
                      fun.passData.remove(ExpressionAnnotations)
                      app
                    }
                  case Right(values) =>
                    val containsErrors = values.exists {
                      case ResolvedExtensionMethod(modRef, _)
                          if bindings.currentModule.getName == modRef.getName =>
                        // The resolved method is a static method in the current module,
                        // but it is called without the type name, so it is an unresolved
                        // symbol.
                        true
                      case _ => false
                    }
                    if (containsErrors) {
                      errors.Resolution.create(
                        lit,
                        new errors.Resolution.ResolverError(ResolutionNotFound)
                      )
                    } else {
                      values.foldLeft(lit)((lit, value) =>
                        lit.updateMetadata(
                          new MetadataPair(this, BindingsMap.Resolution(value))
                        )
                      )
                    }
                }

              } else {
                lit
              }
          }
        }
      case app: Application.Prefix =>
        app.function match {
          case lit: Name.Literal =>
            if (!lit.isMethod)
              resolveReferantApplication(
                app,
                lit,
                bindings,
                params,
                freshNameSupply,
                selfTypeResolution
              )
            else
              resolveLocalApplication(
                app,
                bindings,
                params,
                freshNameSupply,
                selfTypeResolution
              )
          case _ =>
            app.mapExpressions(
              processExpression(
                _,
                bindings,
                params,
                freshNameSupply,
                selfTypeResolution
              )
            )

        }

    }
  }

  private def resolveReferantApplication(
    app: Application.Prefix,
    fun: Name.Literal,
    bindingsMap: BindingsMap,
    params: List[DefinitionArgument],
    freshNameSupply: FreshNameSupply,
    selfTypeResolution: Option[Resolution]
  )(implicit packages: Option[PackageRepository]): Expression = {
    val processedFun = processExpression(
      app.function,
      bindingsMap,
      params,
      freshNameSupply,
      selfTypeResolution,
      isInsideApplication = true
    )
    val processedArgs = app.arguments.map(
      _.mapExpressions(
        processExpression(
          _,
          bindingsMap,
          params,
          freshNameSupply,
          selfTypeResolution
        )
      )
    )
    processedFun.getMetadata(this, classOf[GlobalNames.Metadata]) match {
      case Some(Resolution(resMethod @ ResolvedModuleMethod(mod, _), _))
          if !isLocalVar(fun) =>
        if (app.hasDefaultsSuspended && app.arguments.isEmpty) {
          app
            .updateMetadata(
              new MetadataPair(
                this,
                BindingsMap.Resolution(resMethod)
              )
            )

        } else {
          val self = freshNameSupply
            .newName()
            .updateMetadata(
              new MetadataPair(
                this,
                BindingsMap.Resolution(
                  BindingsMap.ResolvedModule(mod)
                )
              )
            )
          val selfArg = CallArgument.Specified
            .builder()
            .value(self)
            .isSynthetic(true)
            .name(None)
            .build()
          processedFun.passData.remove(this) // Necessary for IrToTruffle
          app.copy(
            processedFun,
            selfArg :: processedArgs
          )
        }
      case _ =>
        app.copy(processedFun, processedArgs)
    }
  }

  private def resolveLocalApplication(
    app: Application.Prefix,
    bindings: BindingsMap,
    params: List[DefinitionArgument],
    freshNameSupply: FreshNameSupply,
    selfTypeResolution: Option[Resolution]
  )(implicit packages: Option[PackageRepository]): Expression = {
    val processedFun =
      processExpression(
        app.function,
        bindings,
        params,
        freshNameSupply,
        selfTypeResolution
      )
    val processedArgs =
      app.arguments.map(
        _.mapExpressions(
          processExpression(
            _,
            bindings,
            params,
            freshNameSupply,
            selfTypeResolution
          )
        )
      )

    val appData = for {
      thisArgPos <- findThisPosition(processedArgs)
      thisArg = processedArgs(thisArgPos)
      thisArgResolution <- thisArg.value.getMetadata(
        this,
        classOf[GlobalNames.Metadata]
      )
      funAsVar <- asGlobalVar(processedFun)
      cons     <- resolveQualName(thisArgResolution, funAsVar)
    } yield (thisArgPos, funAsVar, cons)

    val newApp = appData.flatMap {
      case (
            thisArgPos,
            funAsVar,
            cons: BindingsMap.ResolvedConstructor
          ) =>
        val newFun =
          buildSymbolFor(cons, freshNameSupply).setLocation(funAsVar.location)
        val newArgs = processedArgs.patch(thisArgPos, Nil, 1)
        Some(buildConsApplication(app, cons.cons, newFun, newArgs))
      case _ => None
    }
    def notPartOfType = for {
      thisArgPos <- findThisPosition(processedArgs)
      funAsVar   <- asGlobalVar(processedFun)
      thisArg = processedArgs(thisArgPos).value
      owner <- namedBy(thisArg, bindings) if !owner.hidesItsModule
      held  <- heldByModuleOnly(owner.target, funAsVar.name, bindings)
    } yield {
      val written = writtenAs(thisArg, owner.target)
      // The application stays, with the error as what it calls, so that its
      // external ID, by which the IDE knows the node, is not lost.
      app.copy(
        errors.Resolution.create(
          funAsVar,
          new errors.Resolution.OnlyInModule(
            written,
            adviceFor(owner.target, held, bindings)
          )
        ),
        processedArgs
      )
    }

    newApp
      .orElse(notPartOfType)
      .getOrElse(
        app.copy(processedFun, processedArgs)
      )
  }

  /* Note [A Type Named Like Its Module Is Only The Type]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A name means one thing. `from project.Mod import Mod` binds `Mod` to the
   * type: its constructors and methods are reached through it, the other types
   * and the submodules of module `Mod` are not. `import project.Mod` binds the
   * module, through which everything it holds is reached, `Mod.Mod` being the
   * type.
   *
   * A full name is a module and then a member of it. A library or module that
   * exports the type `Mod` under its module's own path hides that module behind
   * it, so that `Lib.Mod` is the type, and `Lib.Mod.Mod` and `Lib.Mod.Other`
   * are still the full names of what module `Lib.Mod` holds.
   *
   * At run time a type reaches what its module holds only when it hides it so
   * (`InvokeMethodImportResolver`), and the full name is looked up there, as the
   * module is then the one that is there. The error is reported here, where what
   * a path names is known while compiling: nothing is rewritten, so that no
   * compiled module comes to depend on one it does not import.
   */

  /** What an expression names, and whether that is a type that hides its module. */
  private case class Named(
    target: BindingsMap.ResolvedName,
    hidesItsModule: Boolean
  )

  /** What `expression` names, where that is known while compiling. */
  private def namedBy(expression: Expression, bindings: BindingsMap)(implicit
    packages: Option[PackageRepository]
  ): Option[Named] =
    expression.getMetadata(this, classOf[GlobalNames.Metadata]) match {
      case Some(Resolution(target, _)) =>
        Some(Named(target, hidesItsModule = false))
      case None =>
        expression match {
          case app: Application.Prefix if app.arguments.length == 1 =>
            for {
              name  <- asGlobalVar(app.function) if name.isMethod
              owner <- namedBy(app.arguments.head.value, bindings)
              named <- memberOf(owner, name.name, bindings)
            } yield named
          case _ => None
        }
    }

  /** What `owner.name` names. */
  private def memberOf(owner: Named, name: String, bindings: BindingsMap)(
    implicit packages: Option[PackageRepository]
  ): Option[Named] =
    owner.target match {
      case BindingsMap.ResolvedModule(moduleRef) =>
        // The path of a library's `Main` module is the name of the library.
        val moduleName = moduleRef.getName
        val path =
          if (moduleName.item == "Main" && moduleName.path.length == 2)
            moduleName.getParent.get
          else moduleName
        val child = path.createChild(name)
        val exported = Option(moduleRef.unsafeAsModule().getBindingsMap())
          .flatMap(_.resolveExportedName(name).toOption)
        exported match {
          case Some(List(tpe: BindingsMap.ResolvedType)) =>
            val hides = tpe.module.getName == child && tpe.tp.name == child.item
            Some(Named(tpe, hidesItsModule = hides))
          case Some(List(other)) =>
            Some(Named(other, hidesItsModule = false))
          case Some(_) => None
          case None =>
            packages
              .flatMap(_.getLoadedModule(child.toString))
              .map(m =>
                Named(
                  BindingsMap.ResolvedModule(
                    BindingsMap.ModuleReference.Concrete(m)
                  ),
                  hidesItsModule = false
                )
              )
        }
      case target if owner.hidesItsModule =>
        heldByModuleOnly(target, name, bindings)
          .map(Named(_, hidesItsModule = false))
      case _ => None
    }

  /** What `target.member` would be if `target` were its module, when `target` is
    * a type named like that module and `member` is no part of the type.
    */
  private def heldByModuleOnly(
    target: BindingsMap.ResolvedName,
    member: String,
    bindings: BindingsMap
  )(implicit
    packages: Option[PackageRepository]
  ): Option[BindingsMap.ResolvedName] =
    target match {
      case BindingsMap.ResolvedType(moduleRef, tp)
          if moduleRef.getName.item == tp.name =>
        val ownBindings = moduleRef
          .unsafeAsModule()
          .getIr
          .unsafeGetMetadata[BindingAnalysis.Metadata](
            BindingAnalysis,
            "Imported module without bindings analysis results"
          )
        val defined = ownBindings.definedEntities
        // A method's type is recorded as it was written, maybe under another
        // name, so it is looked up where the method is declared. Only another
        // type rules the method out: where the name cannot be looked up, the
        // call is let through rather than refused. A method of `Any` is a method
        // of every type.
        def isMethodOfType(
          entity: BindingsMap.DefinedEntity,
          declaredIn: => BindingsMap
        ) = entity match {
          case method: BindingsMap.ExtensionMethod
              if method.methodName == member =>
            Option(declaredIn).flatMap(
              _.resolveQualifiedName(List(method.tpName)).toOption
            ) match {
              case Some(List(BindingsMap.ResolvedType(owner, written))) =>
                written.name == "Any" ||
                (written.name == tp.name && owner.getName == moduleRef.getName)
              case _ => true
            }
          case _ => false
        }
        // An extension method of a third module that is imported here, whether
        // or not by its name.
        def isImportedMethodOfType =
          bindings.resolvedImports.exists(_.targets.exists {
            _.findExportedSymbolsFor(member).exists {
              case BindingsMap.ResolvedExtensionMethod(declaring, method) =>
                isMethodOfType(
                  method,
                  declaring.unsafeAsModule().getBindingsMap()
                )
              case _ => false
            }
          })
        def isMember =
          tp.members.exists(_.name == member) ||
          defined.exists(isMethodOfType(_, ownBindings)) ||
          bindings.definedEntities.exists(isMethodOfType(_, bindings)) ||
          isImportedMethodOfType
        def sibling = defined.collectFirst {
          case t: BindingsMap.Type if t.name == member =>
            BindingsMap.ResolvedType(moduleRef, t)
        }
        def submodule = packages
          .flatMap(
            _.getLoadedModule(moduleRef.getName.createChild(member).toString)
          )
          .map(m =>
            BindingsMap.ResolvedModule(BindingsMap.ModuleReference.Concrete(m))
          )

        // What the module holds is looked for first: this runs for every call on
        // a type named like its module, as `Table.new`.
        sibling.orElse(submodule).filterNot(_ => isMember)
      case _ => None
    }

  /** The path as the source wrote it, for an error message. */
  private def writtenAs(
    expression: Expression,
    target: BindingsMap.ResolvedName
  ): String =
    expression match {
      case name: Name.Literal => name.name
      case _: Name.SelfType   => "Self"
      case app: Application.Prefix if app.arguments.length == 1 =>
        (app.function, app.arguments.head.value) match {
          case (name: Name.Literal, owner: Name.Literal) =>
            s"${owner.name}.${name.name}"
          case (name: Name.Literal, owner) =>
            s"${writtenAs(owner, target)}.${name.name}"
          case _ => target.qualifiedName.item
        }
      case _ => target.qualifiedName.item
    }

  /** What to write instead of asking the type `owner` for `held`; `None` where
    * `held` is the type itself.
    */
  private def adviceFor(
    owner: BindingsMap.ResolvedName,
    held: BindingsMap.ResolvedName,
    bindings: BindingsMap
  ): Option[String] =
    held match {
      case tpe: BindingsMap.ResolvedType if tpe == owner => None
      case BindingsMap.ResolvedType(moduleRef, tp)
          if moduleRef.getName == bindings.currentModule.getName =>
        Some(s"Write `${tp.name}`, which this module defines")
      case BindingsMap.ResolvedType(moduleRef, tp) =>
        Some(s"Import it with `from ${moduleRef.getName} import ${tp.name}`")
      case _ =>
        val module = held.qualifiedName
        val hasSameNamedType = Option(
          held.module.unsafeAsModule().getBindingsMap()
        ).exists(_.definedEntities.exists {
          case t: BindingsMap.Type => t.name == module.item
          case _                   => false
        })
        val importModule = s"Import the module with `import $module`"
        Some(
          if (hasSameNamedType)
            s"$importModule, or its type with `from $module import ${module.item}`"
          else importModule
        )
    }

  private def buildConsApplication(
    originalApp: Application.Prefix,
    calledCons: BindingsMap.Cons,
    newFun: Expression,
    newArgs: List[CallArgument]
  ): Expression = {
    if (
      newArgs.isEmpty && (!originalApp.hasDefaultsSuspended || calledCons.arity == 0)
    ) {
      newFun
    } else {
      originalApp.copy(newFun, newArgs)
    }
  }

  private def buildSymbolFor(
    cons: BindingsMap.ResolvedConstructor,
    freshNameSupply: FreshNameSupply
  ): Expression = {
    freshNameSupply
      .newName()
      .updateMetadata(new MetadataPair(this, BindingsMap.Resolution(cons)))
  }

  private def resolveQualName(
    thisResolution: BindingsMap.Resolution,
    consName: Name.Literal
  ): Option[BindingsMap.ResolvedName] =
    thisResolution.target match {
      case BindingsMap.ResolvedModule(module) =>
        val resolution = module
          .unsafeAsModule()
          .getIr
          .unsafeGetMetadata[BindingAnalysis.Metadata](
            BindingAnalysis,
            "Imported module without bindings analysis results"
          )
          .resolveExportedName(consName.name)
        resolution match {
          case Right(List(res)) => Some(res)
          case _                => None
        }
      case _ => None
    }

  private def findThisPosition(args: List[CallArgument]): Option[Int] = {
    val ix = args.indexWhere(arg =>
      arg.name.exists(
        _.name == ConstantsNames.SELF_ARGUMENT
      ) || arg.name.isEmpty
    )
    if (ix == -1) None else Some(ix)
  }

  private def asGlobalVar(ir: IR): Option[Name.Literal] =
    ir match {
      case name: Name.Literal =>
        if (!hasAliasMeta(name) || isLocalVar(name)) None else Some(name)
      case _ => None
    }

  private def isLocalVar(name: Name.Literal): Boolean = {
    name.getMetadata(AliasAnalysis, classOf[AliasAnalysis.Metadata]) match {
      case None => false
      case Some(aliasMeta) =>
        val aliasInfo = aliasMeta.unsafeAs[AliasInfo.Occurrence]
        val defLink   = aliasInfo.graph.defLinkFor(aliasInfo.id)
        defLink.isDefined
    }
  }

  private def hasAliasMeta(ir: IR): Boolean = {
    ir.getMetadata(AliasAnalysis).isDefined
  }
}
