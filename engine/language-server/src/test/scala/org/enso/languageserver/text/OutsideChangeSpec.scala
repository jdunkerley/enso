package org.enso.languageserver.text

import io.circe.generic.auto._
import io.circe.parser.decode
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpec

import scala.io.Source
import scala.util.Using

/** The cases are shared with `mergeOutsideChange.test.ts` in `app/ydoc-server`:
  * the two merges must stay alike.
  */
class OutsideChangeSpec extends AnyWordSpec with Matchers {

  private case class Case(
    name: String,
    base: String,
    file: String,
    ours: String,
    merged: String
  )

  private val cases: Vector[Case] = {
    val stream = getClass.getResourceAsStream("outside-change-cases.json")
    val text =
      Using.resource(Source.fromInputStream(stream, "UTF-8"))(_.mkString)
    decode[Vector[Case]](text).fold(throw _, identity)
  }

  private def metadata(name: String): String =
    "\n\n\n#### METADATA ####\n[]\n" + s"""{"$name":1}"""

  "OutsideChange.merge" should {
    cases.foreach { it =>
      s"merge: ${it.name}" in {
        OutsideChange.merge(it.base, it.file, it.ours) shouldEqual it.merged
      }
    }

    "take the metadata of the side that changed it" in {
      val merged = "f = 1\ng = 2"
      OutsideChange.merge(
        "f = 0" + metadata("old"),
        "f = 1" + metadata("file"),
        "f = 0\ng = 2" + metadata("old")
      ) shouldEqual merged + metadata("file")
      OutsideChange.merge(
        "f = 0" + metadata("old"),
        "f = 1" + metadata("old"),
        "f = 0\ng = 2" + metadata("buffer")
      ) shouldEqual merged + metadata("buffer")
    }

    "take the metadata of the buffer when both sides changed it" in {
      OutsideChange.merge(
        "f = 0" + metadata("old"),
        "f = 1" + metadata("file"),
        "f = 0\ng = 2" + metadata("buffer")
      ) shouldEqual "f = 1\ng = 2" + metadata("buffer")
    }

    "merge long files" in {
      val base   = (1 to 5000).map(i => s"line $i").toVector
      val disk   = base.map(line => s"$line changed")
      val buffer = base.updated(2500, "typed")
      val merged = OutsideChange
        .merge(base.mkString("\n"), disk.mkString("\n"), buffer.mkString("\n"))
        .split("\n")
        .toVector
      merged should contain("typed")
      merged should contain allElementsOf disk
    }
  }
}
