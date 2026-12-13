import EnsoProjects.ProjectFinder
import sbt.*

import java.nio.file.Path

/** Helper for running lint steps on Enso code. */
class EnsoLint(
  baseDirectory: File,
  engineDistributionRoot: File,
  log: sbt.Logger
) {
  def check(what: EnsoLint.LintTarget): Unit = {
    val projectFinder = new EnsoProjects.ProjectFinder(baseDirectory.toPath)
    val allProjects =
      projectFinder.findStandardLibraries() ++ projectFinder.findTests()

    val success = what match {
      case EnsoLint.LintTarget.FindByName(name) =>
        val foundByName = allProjects.filter(_.name == name)
        val project = foundByName match {
          case Seq(proj) => proj
          case _         => EnsoProjects.ofPath(Path.of(name))
        }
        runCompiler(Seq(project.path.toFile))
      case EnsoLint.LintTarget.All =>
        runAll(projectFinder)
    }

    if (!success) {
      throw new RuntimeException(
        s"Linting failed due to warnings/errors."
      )
    }
  }

  /** Will run linting on all the projects - stdlibs and tests.
    * linting of stdlibs and tests cannot be run together as they have different
    * parent directory.
    * See https://github.com/enso-org/enso/pull/14296#discussion_r2538984048
    * @return true if all linting passed without errors/warnings
    */
  private def runAll(projectFinder: ProjectFinder): Boolean = {
    val stdLibs = EnsoLint.inCompileOrder(projectFinder.findStandardLibraries())
    val (internal, regular) = EnsoLint
      .inCompileOrder(projectFinder.findTests())
      .partition(_.usesPrivateAccess)

    val stdLibsSuccess = runCompiler(
      stdLibs.map(_.path.toFile)
    )
    val regularSuccess = runCompiler(regular.map(_.path.toFile))
    val internalSuccess = runCompiler(
      internal.map(_.path.toFile),
      disablePrivateCheck = true
    )
    stdLibsSuccess && regularSuccess && internalSuccess
  }

  private def runCompiler(
    paths: Seq[File],
    disablePrivateCheck: Boolean = false
  ): Boolean = {
    val pathNames = paths
      .map(p => nameSuffix(p.toPath))
      .sorted
      .mkString(", ")
    log.info(s"Linting [$pathNames]")

    val absPaths = paths
      .map(_.getAbsoluteFile.toString)
    val disablePrivateCheckArg = if (disablePrivateCheck) {
      Seq("--disable-private-check")
    } else {
      Seq()
    }
    val env = Map(
      "JAVA_TOOL_OPTIONS" ->
      ("-Dorg.enso.compiler.noSourceArchives=" + absPaths.mkString(","))
    )
    val args = disablePrivateCheckArg ++ Seq(
      "--enable-static-analysis",
      "--hide-progress",
      "-Werror",
      "--compile"
    ) ++ absPaths

    DistributionPackage.runEnginePackage(
      engineDistributionRoot,
      args,
      log,
      Some(paths.head.getAbsoluteFile.getParentFile),
      env = env
    )
  }

  private def nameSuffix(path: Path): String = {
    val suffix = 3
    if (path.getNameCount > suffix) {
      path.subpath(path.getNameCount - suffix, path.getNameCount).toString
    } else {
      path.toString
    }
  }
}

object EnsoLint {

  /* Note [The Lint Compiles A Project That Prefers Local Libraries First]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * `enso --compile a b c` compiles every project in one context whose project
   * is the first path (`Main.compile`), and library resolution follows that
   * project's `prefer-local-libraries` alone (`DefaultPackageRepository`).
   * Without it, `enso_dev.Base_Tests` (a sibling test project, not in the
   * edition) cannot be resolved, so a test project importing it fails with
   * "The library `enso_dev.Base_Tests` is not defined within the edition".
   *
   * The projects used to be passed in directory listing order, which differs
   * between file systems: on GitHub's Azure runners `Microsoft_Tests` came
   * first (it prefers local libraries) and the lint passed; on its AWS
   * runners `XML_Tests` came first (it does not) and the lint failed at
   * `Fixed_Width_Tests`, the first project importing `Base_Tests`. So the
   * projects are sorted by path, and those that prefer local libraries go
   * first.
   */
  def inCompileOrder(
    projects: Seq[EnsoProjects.Project]
  ): Seq[EnsoProjects.Project] = {
    val (local, other) =
      projects.sortBy(_.path.toString).partition(prefersLocalLibraries)
    local ++ other
  }

  /** The top-level `prefer-local-libraries` of a project's `package.yaml`,
    * read as the engine reads it: `org.enso.pkg.Config.yamlDecoder` decodes
    * the field with `YamlDecoder.booleanDecoderYaml`
    * (`lib/scala/yaml/.../YamlDecoder.scala`), which takes the node's scalar
    * text and accepts exactly `true` and `false`, quoted or not (so `"true"`
    * is true, while `True` or `yes` are errors). This mirrors it on the same
    * SnakeYAML node tree. A missing key is false (the engine's default), and
    * so is anything the engine would reject or a file that cannot be read or
    * parsed: such a project does not load, and its place in the order does
    * not matter.
    */
  private def prefersLocalLibraries(project: EnsoProjects.Project): Boolean = {
    import org.yaml.snakeyaml.nodes.{MappingNode, ScalarNode}
    import scala.jdk.CollectionConverters._
    val config = project.path.resolve("package.yaml").toFile
    scala.util
      .Try(IO.read(config))
      .flatMap(text =>
        scala.util.Try(
          new org.yaml.snakeyaml.Yaml().compose(new java.io.StringReader(text))
        )
      )
      .toOption
      .collect { case mapping: MappingNode => mapping }
      // the last entry of the key wins, as in `YamlDecoder.mappingKV`
      .flatMap(
        _.getValue.asScala.reverseIterator
          .find(_.getKeyNode match {
            case key: ScalarNode => key.getValue == "prefer-local-libraries"
            case _               => false
          })
      )
      .exists(_.getValueNode match {
        case value: ScalarNode => value.getValue == "true"
        case _                 => false
      })
  }

  sealed trait LintTarget
  object LintTarget {
    case class FindByName(name: String) extends LintTarget
    case object All                     extends LintTarget
  }
}
