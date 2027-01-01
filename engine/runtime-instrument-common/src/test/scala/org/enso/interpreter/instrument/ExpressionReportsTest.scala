package org.enso.interpreter.instrument

import org.enso.interpreter.instrument.ExpressionReports.Stopped
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.UUID

/** Note [What A Stopped Run Leaves] in StoppedExpressions. */
class ExpressionReportsTest extends AnyFlatSpec with Matchers {

  private val first  = new UUID(0, 1)
  private val second = new UUID(0, 2)
  private val inner  = new UUID(0, 3)
  private val third  = new UUID(0, 4)
  private val nodes  = List(first, second, third)

  private val waits = Stopped(false, Some(false), canWrite = false)

  private def evaluate(
    reports: ExpressionReports,
    id: UUID,
    writes: Boolean
  ): Unit = {
    reports.setRunning(id)
    reports.setValued(id, writes)
  }

  it should "tell the node that ran from those that waited, and not name those that have a value" in {
    val reports = new ExpressionReports
    reports.setPending(Seq(first))
    evaluate(reports, first, writes = true)
    reports.setRunning(second) shouldBe true
    reports.setRunning(inner) shouldBe false
    reports.stop(nodes, None, hasAsked = true) shouldEqual Map(
      second -> Stopped(true, None, canWrite = true),
      third  -> waits
    )
    reports.isStopped(second) shouldBe true
    reports.isStopped(first) shouldBe false
  }

  it should "take a node that is evaluated again for one that has no value" in {
    val reports = new ExpressionReports
    evaluate(reports, first, writes  = false)
    evaluate(reports, second, writes = false)
    reports.runStarts(isHeld         = false)
    evaluate(reports, first, writes  = false)
    reports.setRunning(second)
    reports.isFinished(first) shouldBe true
    reports.isFinished(second) shouldBe false
    reports.stop(List(second), Some(false), hasAsked = false) shouldEqual Map(
      second -> Stopped(true, Some(false), canWrite = false)
    )
  }

  it should "keep what is stopped in a held run, whatever becomes pending" in {
    val reports = new ExpressionReports
    evaluate(reports, first, writes = false)
    reports.setRunning(second)
    reports.stop(List(second), Some(false), hasAsked = false)
    reports.runStarts(isHeld                         = true)
    reports.setPending(Seq(first, second))
    reports.isStopped(first) shouldBe false
    reports.isStopped(second) shouldBe true
    reports.runStarts(isHeld = false)
    reports.setPending(Seq(second))
    reports.isStopped(second) shouldBe false
  }

  it should "say of a part of a node what it says of the node" in {
    val reports = new ExpressionReports
    reports.setPending(Seq(inner))
    reports.setRunning(second)
    reports.setRunning(inner)
    reports.stop(List(second), None, hasAsked = true).values.toSet shouldEqual
    Set(Stopped(true, None, canWrite = true))
  }

  it should "know of a node that waits whether it wrote when it was last evaluated" in {
    val reports = new ExpressionReports
    evaluate(reports, first, writes  = false)
    evaluate(reports, second, writes = true)
    evaluate(reports, third, writes  = true)
    // it was changed to one that does not
    evaluate(reports, third, writes = false)
    reports.forgetValues()
    reports.stop(nodes, Some(false), hasAsked = false) shouldEqual Map(
      first  -> waits,
      second -> Stopped(false, Some(false), canWrite = true),
      third  -> waits
    )
  }

  it should "not take a value from the cache for an evaluation" in {
    val reports = new ExpressionReports
    evaluate(reports, first, writes = true)
    // the node before it asked last
    reports.setValued(second, hasAsked = true)
    reports.setValued(first, hasAsked  = false)
    reports.forgetValues()
    reports.stop(List(first, second), None, hasAsked = true) shouldEqual Map(
      first  -> Stopped(false, Some(false), canWrite = true),
      second -> waits
    )
  }

  it should "keep what it said of a stopped node until a run evaluates it" in {
    val reports = new ExpressionReports
    reports.setRunning(first)
    val stopped = reports.stop(List(first), None, hasAsked = true)
    reports.stop(List(first), Some(false), hasAsked = false) shouldEqual stopped
    reports.clearStopped() shouldEqual Set(first)
    reports.isStopped(first) shouldBe false
    // which did not come to it
    reports.stop(Nil, Some(false), hasAsked = false) shouldEqual Map(
      first -> Stopped(false, Some(false), canWrite = true)
    )
  }
}
