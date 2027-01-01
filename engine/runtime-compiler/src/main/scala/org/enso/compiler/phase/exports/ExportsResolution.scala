package org.enso.compiler.phase.exports

import org.enso.compiler.data.BindingsMap
import org.enso.compiler.data.BindingsMap.ModuleReference.Concrete
import org.enso.compiler.data.BindingsMap.{
  ExportedModule,
  ImportTarget,
  ResolvedConstructor,
  ResolvedConversionMethod,
  ResolvedExtensionMethod,
  ResolvedImport,
  ResolvedMethod,
  ResolvedModule,
  ResolvedModuleMethod,
  ResolvedName,
  ResolvedType
}
import org.enso.compiler.context.CompilerContext
import org.enso.compiler.context.CompilerContext.Module
import org.enso.compiler.core.{CompilerError, IR}
import org.enso.compiler.core.ir.Name
import org.enso.compiler.core.ir.expression.errors.ImportExport
import org.enso.compiler.core.ir.module.scope.{definition, Definition, Export}

import scala.collection.mutable

/** An exception signaling a loop in the export statements.
  * @param modules the modules forming the cycle.
  */
case class ExportCycleException(modules: List[Module])
    extends Exception(
      "Compilation aborted due to a cycle in export statements."
    )

class ExportsResolution(private val context: CompilerContext) {

  private def getBindings(module: Module): BindingsMap = module.getBindingsMap()

  def buildModuleGraph(modules: List[Module]): List[Node] = {
    val moduleTargets = modules.map(m => ResolvedModule(Concrete(m)))
    val nodes = mutable.Map[ImportTarget, Node](
      moduleTargets.map(mod => (mod, Node(mod))): _*
    )
    moduleTargets.foreach { module =>
      val compilerModule: Module = module.module.unsafeAsModule()
      val bindings               = getBindings(compilerModule)
      val exports = if (bindings != null) {
        bindings.getDirectlyExportedModules
      } else {
        context.updateModule(
          compilerModule,
          u => {
            u.bindingsMap(null)
            u.invalidateCache()
            u.loadedFromCache(false)
          }
        )
        Nil
      }
      val node = nodes(module)
      node.exports = exports.flatMap {
        case ExportedModule(exportedMod, rename, symbols) =>
          // Don't create edges for self-exports
          if (exportedMod.qualifiedName != module.qualifiedName) {
            Some(
              Edge(
                node,
                symbols,
                rename,
                nodes.getOrElseUpdate(exportedMod, Node(exportedMod))
              )
            )
          } else {
            None
          }
      }
      node.exports.foreach { edge => edge.exportee.exportedBy ::= edge }
    }
    nodes.values.toList
  }

  private def findCycles(nodes: List[Node]): List[List[Node]] = {
    val visited: mutable.Set[Node]    = mutable.Set()
    val inProgress: mutable.Set[Node] = mutable.Set()
    var foundCycles: List[List[Node]] = List()
    def go(node: Node): Option[(Node, List[Node])] = {
      if (inProgress.contains(node)) {
        Some((node, List()))
      } else if (visited.contains(node)) {
        None
      } else {
        inProgress.add(node)
        val children        = node.exports.map(_.exportee)
        val childrenResults = children.flatMap(go)
        inProgress.remove(node)
        visited.add(node)
        childrenResults match {
          case List() => None
          case (mod, path) :: _ =>
            if (mod == node) {
              foundCycles = (mod :: path) :: foundCycles
              None
            } else {
              Some((mod, node :: path))
            }
        }

      }
    }
    nodes.foreach(go)
    foundCycles
  }

  private def topsort(nodes: List[Node]): List[Node] = {
    val degrees            = mutable.Map[Node, Int]()
    var result: List[Node] = List()
    nodes.foreach { node =>
      degrees(node) = node.exports.length
    }
    while (degrees.nonEmpty) {
      val q = mutable.Queue[Node]()
      degrees.find { case (_, deg) => deg == 0 } match {
        case Some((entry, _)) => q.enqueue(entry)
        case None =>
          throw new CompilerError(
            "Export statements form a cycle among " +
            degrees.keys.map(_.module.qualifiedName).mkString(", ")
          )
      }
      while (q.nonEmpty) {
        val item = q.dequeue()
        degrees -= item
        item.exportedBy.foreach { edge =>
          degrees(edge.exporter) -= 1
          if (degrees(edge.exporter) == 0) {
            q.enqueue(edge.exporter)
          }
        }
        result ::= item
      }
    }
    result.reverse
  }

  /** Fills in the [[BindingsMap.exportedSymbols]] field for every given module.
    * This field is only filled with the symbols that are resolved. The symbols
    * that are not resolved are ignored at this staged.
    */
  private def resolveExportedSymbols(modules: List[Module]): Unit = {
    modules.foreach { module =>
      val bindings = getBindings(module)
      val ownEntities =
        bindings.definedEntities
          .filter(_.canExport)
          .map(e => ExportedName(e.name, e.resolvedIn(module), None))
      val exportedEntities = for {
        ResolvedImport(_, exports, targets) <- bindings.resolvedImports
        exp                                 <- exports
        target                              <- targets
        exportedName                        <- namesExportedFrom(exp, target)
      } yield exportedName

      val conflicts = List.newBuilder[ImportExport]
      val symbols = (ownEntities ++ exportedEntities).groupBy(_.name).map {
        case (name, exportedNames) =>
          val resolvedNames = exportedNames.map(_.resolved).distinct
          if (areResolvedNamesConsistent(resolvedNames)) {
            (name, resolvedNames)
          } else {
            val (kept, errors) = resolveConflict(module, exportedNames)
            conflicts ++= errors
            (name, kept)
          }
      }
      bindings.exportedSymbols(symbols)
      reportConflicts(module, conflicts.result())
    }
  }

  /** A name that a module exports.
    *
    * @param name the name
    * @param resolved what it means
    * @param source the export and the place of the name in it, or `None` for
    *               what the module itself defines
    */
  private case class ExportedName(
    name: String,
    resolved: ResolvedName,
    source: Option[(Export.Module, Name)]
  )

  /** The names that an export gives other modules, each with what it means.
    *
    * `export project.X.Z` exports its target itself. `from project.X export Z`
    * has the module `X` as its target (or a type, and `Z` is a constructor), and
    * exports what that one exports as `Z`. This is known by now, as the modules
    * are sorted so that `X` comes first. A name it does not export is left out,
    * and is an error in [[ExportSymbolAnalysis]].
    */
  private def namesExportedFrom(
    exp: Export.Module,
    target: ImportTarget
  ): List[ExportedName] =
    exp.onlyNames match {
      case Some(onlyNames) =>
        for {
          name     <- onlyNames
          resolved <- target.findExportedSymbolsFor(name.name)
        } yield ExportedName(name.name, resolved, Some((exp, name)))
      case None =>
        val name = exp.rename.getOrElse(exp.name.parts.last)
        List(ExportedName(name.name, target, Some((exp, name))))
    }

  /* Note [Two Exports Of One Name]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A name that a module exports as two things that cannot share it keeps the
   * first meaning, and each further export is an error. So other modules see
   * the same meaning whatever order the imports were resolved in. First is what
   * the module defines, then its submodules (the compiler exports them), then
   * the exports in the order of the source.
   *
   * The error is added to the diagnostics of the module's IR, and does not
   * replace the export, as those of ExportSymbolAnalysis do. In the IDE another
   * module's edit can bring a conflict about, and a later one can end it, while
   * the module with the exports is not parsed again. So each resolution removes
   * the errors of the one before.
   */

  /** Finds the meaning a name keeps, and the errors for its others. See Note
    * [Two Exports Of One Name].
    */
  private def resolveConflict(
    module: Module,
    exportedNames: List[ExportedName]
  ): (List[ResolvedName], List[ImportExport]) = {
    val inOrder = exportedNames.sortBy(_.source match {
      case None                              => (0, 0)
      case Some((exp, _)) if exp.isSynthetic => (1, 0)
      case Some((exp, name)) =>
        (2, name.location.orElse(exp.location).map(_.start).getOrElse(0))
    })
    inOrder.foldLeft((List[ResolvedName](), List[ImportExport]())) {
      case ((kept, errors), next) =>
        if (kept.contains(next.resolved)) (kept, errors)
        else if (areResolvedNamesConsistent(kept :+ next.resolved))
          (kept :+ next.resolved, errors)
        else if (isMethodNamedAsType(kept.head, next)) (kept, errors)
        else {
          val reason = new ImportExport.ConflictingExport(
            next.name,
            describe(kept.head),
            describe(next.resolved)
          )
          (kept, errors :+ ImportExport.create(placeOf(module, next), reason))
        }
    }
  }

  /** The IR at which to report a conflicting export: the exported name. The
    * export of a submodule is not in the source, but the definition that has the
    * same name is. If the module defines both, it is the second definition.
    */
  private def placeOf(module: Module, exportedName: ExportedName): IR = {
    def isNamed(name: Name) = name.name == exportedName.name
    def types = module.getIr.bindings.collect {
      case tp: Definition.Type if isNamed(tp.name) => tp.name
    }
    def methods = module.getIr.bindings.collect {
      case method: definition.Method if isNamed(method.methodName) =>
        method.methodName
    }
    exportedName.source match {
      case None => methods.headOption.getOrElse(module.getIr)
      case Some((exp, _)) if exp.isSynthetic =>
        (types ++ methods).headOption.getOrElse(exp)
      case Some((exp, name)) => if (name.location.isDefined) name else exp
    }
  }

  /** OverloadsResolution reports a method of a module named as one of its types. */
  private def isMethodNamedAsType(first: ResolvedName, next: ExportedName) =
    next.source.isEmpty && first.isInstanceOf[ResolvedType] &&
    next.resolved.isInstanceOf[ResolvedModuleMethod]

  private def describe(resolved: ResolvedName): String = {
    val kind = resolved match {
      case _: ResolvedType        => "type"
      case _: ResolvedConstructor => "constructor"
      case _: ResolvedModule      => "module"
      case _: ResolvedMethod      => "method"
      case _                      => "polyglot symbol"
    }
    s"the $kind `${resolved.qualifiedName}`"
  }

  /** See Note [Two Exports Of One Name]. */
  private def reportConflicts(
    module: Module,
    conflicts: List[ImportExport]
  ): Unit = {
    val ir = module.getIr
    if (ir != null && (conflicts.nonEmpty || ir.diagnostics() != null)) {
      val diagnostics = ir.getDiagnostics
      diagnostics.removeIf {
        case err: ImportExport =>
          err.reason.isInstanceOf[ImportExport.ConflictingExport]
        case _ => false
      }
      conflicts.foreach(diagnostics.add(_))
    }
  }

  /** If there are multiple resolved names for one exported symbol, they must be consistent.
    * I.e., either they are all static (extension) and module methods, or all conversion methods.
    * We cannot, for example, export type and a module for one symbol - that would result
    * in a collision.
    * @return true if they are consistent, false otherwise.
    */
  private def areResolvedNamesConsistent(
    resolvedNames: List[ResolvedName]
  ): Boolean = {
    if (resolvedNames.size > 1) {
      val allStaticOrModuleMethods = resolvedNames.forall {
        case _: ResolvedExtensionMethod => true
        case _: ResolvedModuleMethod    => true
        case _                          => false
      }
      val allConversionMethods =
        resolvedNames.forall(_.isInstanceOf[ResolvedConversionMethod])
      allStaticOrModuleMethods || allConversionMethods
    } else {
      true
    }
  }

  /** Performs exports resolution on a selected set of modules.
    *
    * The exports graph is validated and stored in the individual modules' binding maps,
    * allowing further use.
    *
    * The method returns a list containing the original modules, in
    * a topological order, such that any module exported by a given module
    * comes before it in the list.
    *
    * @param modules the modules to process.
    * @return the original modules, sorted topologically.
    * @throws ExportCycleException when the export statements form a cycle.
    */
  @throws[ExportCycleException]
  def run(modules: List[Module]): List[Module] = {
    val graph  = buildModuleGraph(modules)
    val cycles = findCycles(graph)
    if (cycles.nonEmpty) {
      throw ExportCycleException(
        cycles.head.map(_.module.module.unsafeAsModule())
      )
    }
    val tops       = topsort(graph)
    val topModules = tops.map(_.module)
    // The graph also has the modules that these export. They come from a
    // bindings cache and have their symbols. What those come from can be a
    // module that is not resolved yet, as the graph has no edge to it.
    resolveExportedSymbols(
      topModules.map(_.module.unsafeAsModule()).filter(modules.toSet)
    )
    // Take _last_ occurrence of each module
    topModules.map(_.module.unsafeAsModule()).reverse.distinct.reverse
  }

  /** A fast version of [[run]] that does sorting of modules but
    * neither performs cycle checks nor resolves exports.
    */
  def runSort(modules: List[Module]): List[Module] = {
    val graph      = buildModuleGraph(modules)
    val tops       = topsort(graph)
    val topModules = tops.map(_.module)
    topModules.map(_.module.unsafeAsModule()).reverse.distinct.reverse
  }
}
