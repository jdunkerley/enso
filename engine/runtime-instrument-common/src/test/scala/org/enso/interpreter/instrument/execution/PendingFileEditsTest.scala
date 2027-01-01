package org.enso.interpreter.instrument.execution

import org.enso.text.editing.model.{IdMap, Span}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.File
import java.util.UUID

class PendingFileEditsTest extends AnyFlatSpec with Matchers {

  "PendingFileEdits" should "keep no position of an id but the last" in {
    val file          = new File("Main.enso")
    val pending       = new PendingFileEdits()
    val (kept, moved) = (UUID.randomUUID(), UUID.randomUUID())
    val first         = IdMap(Vector(Span(0, 1) -> kept, Span(4, 5) -> moved))
    val second        = IdMap(Vector(Span(0, 1) -> kept, Span(9, 10) -> moved))

    pending.updateIdMap(file, first)
    pending.updateIdMap(file, second)
    pending.removeIdMap(file) shouldBe Some(second)
    pending.removeIdMap(file) shouldBe None
  }
}
