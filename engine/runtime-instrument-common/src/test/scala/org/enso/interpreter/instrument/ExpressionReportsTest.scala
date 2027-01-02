package org.enso.interpreter.instrument

import org.enso.interpreter.instrument.ExpressionReports.{Program, Stopped}
import org.enso.interpreter.runtime.state.WriteLog
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.UUID

/** Notes [What A Stopped Run Leaves] in StoppedExpressions and [What Runs
  * Belongs To A Program] in ExpressionReports.
  */
class ExpressionReportsTest extends AnyFlatSpec with Matchers {

  private val first  = new UUID(0, 1)
  private val second = new UUID(0, 2)
  private val inner  = new UUID(0, 3)
  private val third  = new UUID(0, 4)
  private val nodes  = List(first, second, third)

  /** An assignment: `second` is the node, and is what it binds. */
  private val binding = new UUID(0, 5)

  private val nodeOf =
    Map(first -> first, second -> second, third -> third) ++
    Map(inner -> second)

  private val waits = Stopped(false, Some(false), canWrite = false)

  /** A program with its log, as its guest task has them. */
  private class Run(
    val reports: ExpressionReports,
    shown: Option[Map[UUID, UUID]] = Some(nodeOf)
  ) {
    private val log      = new WriteLog
    val program: Program = reports.programStarts(log, shown)

    /** A node is being evaluated, and has asked whether it may write. */
    def begin(id: UUID, allowed: Option[Boolean] = None): Unit = {
      reports.nodeStarts(program, id)
      allowed.foreach(log.asked)
    }

    def evaluate(id: UUID, allowed: Option[Boolean] = None): Unit = {
      begin(id, allowed)
      reports.setValued(program, id)
    }

    def isInterrupted(): Unit = reports.programEnds(program, true)
    def ends(): Unit          = reports.programEnds(program, false)
  }

  private def writes    = Some(true)
  private def mayNot    = Some(false)
  private def newReport = new ExpressionReports

  it should "tell the node that ran from those that waited, and not name those that have a value" in {
    val reports = newReport
    val run     = new Run(reports)
    reports.setPending(Seq(first, inner), isHeld = false)
    run.evaluate(first, writes)
    run.begin(second, writes)
    run.isInterrupted()
    reports.stop(nodes) shouldEqual Map(
      second -> Stopped(true, None, canWrite = true),
      // a part of a node is told as the node is
      inner -> Stopped(true, None, canWrite = true),
      third -> waits
    )
    reports.isStopped(second) shouldBe true
    reports.isStopped(first) shouldBe false
  }

  it should "take a node that is evaluated again for one that has no value" in {
    val reports = newReport
    val before  = new Run(reports)
    before.evaluate(first)
    before.evaluate(second)
    before.ends()
    reports.runStarts(Some(nodeOf))
    val run = new Run(reports)
    run.evaluate(first)
    run.begin(second)
    reports.isFinished(first) shouldBe true
    reports.isFinished(second) shouldBe false
    run.isInterrupted()
    reports.stop(List(second)) shouldEqual Map(
      second -> Stopped(true, Some(false), canWrite = false)
    )
  }

  it should "know what the program of an earlier run still evaluates" in {
    val reports = newReport
    val earlier = new Run(reports)
    earlier.begin(first, writes)
    // the user runs another node, or enters a function
    reports.runStarts(Some(nodeOf))
    reports.forgetValues()
    val next = new Run(reports)
    next.begin(second, mayNot)
    earlier.isInterrupted()
    next.isInterrupted()
    reports.stop(nodes) shouldEqual Map(
      first  -> Stopped(true, None, canWrite = true),
      second -> Stopped(true, Some(false), canWrite = true),
      third  -> waits
    )
    // told once
    reports.clearStopped()
    reports.stop(Nil).get(first).map(_.wasRunning) shouldEqual Some(false)
  }

  it should "not promise anything of a node that has not ended" in {
    val reports = newReport
    new Run(reports).begin(first)
    reports.stop(List(first)) shouldEqual Map(
      first -> Stopped(true, None, canWrite = true)
    )
  }

  it should "forget what a program was at if it was not interrupted, or has gone on" in {
    val reports = newReport
    val failed  = new Run(reports)
    failed.begin(first, writes)
    failed.ends()
    val abandoned = new Run(reports)
    abandoned.begin(second, writes)
    reports.setValued(abandoned.program, second)
    abandoned.isInterrupted()
    reports.stop(nodes) shouldEqual Map(
      first -> Stopped(false, Some(false), canWrite = true),
      third -> waits
    )
  }

  it should "keep what is stopped in a held context, whatever becomes pending" in {
    val reports = newReport
    val run     = new Run(reports)
    run.evaluate(first)
    run.begin(second, writes)
    run.isInterrupted()
    val stopped = reports.stop(List(second, third))
    reports.valuedOf(nodes.toSet) shouldEqual Set(first)
    reports.setPending(Seq(first, second, inner), isHeld = true)
    reports.pendingNodes shouldEqual Set(first)
    // what is known of it is not lost, and told of its parts
    reports.stop(Nil) shouldEqual stopped
      .updated(first, waits)
      .updated(inner, stopped(second))

    // one of them is run alone
    reports.clearStopped(Set(first, third)) shouldEqual Set(first, third)
    reports.isStopped(second) shouldBe true
    reports.clearStopped(Set(second)) shouldEqual Set(second, inner)
    reports.isStopped(second) shouldBe false
  }

  it should "not take what an earlier program computes for the value of a node" in {
    val reports = newReport
    val earlier = new Run(reports)
    earlier.begin(first, writes)
    reports.setInvalidated(nodes, isHeld = false)
    reports.setValued(earlier.program, first)
    earlier.evaluate(second, writes)
    earlier.evaluate(third)
    earlier.ends()
    reports.runStarts(Some(nodeOf))
    val run = new Run(reports)
    run.evaluate(first)
    run.isInterrupted()
    reports.stop(nodes) shouldEqual Map(
      // but what it has written is written
      second -> Stopped(false, None, canWrite = true),
      third  -> waits
    )
  }

  it should "take the part of a node, or what is around it, for no node" in {
    val reports = newReport
    val run     = new Run(reports)
    run.evaluate(first)
    run.begin(second, writes)
    // these have a value, and the node goes on
    reports.setValued(run.program, inner)
    reports.setValued(run.program, binding)
    reports.valuedOf(Set(second)) shouldEqual Set()
    run.isInterrupted()
    reports.stop(nodes)(second) shouldEqual
    Stopped(true, None, canWrite = true)
  }

  it should "hold nothing for what is no node, but for one that it does not know" in {
    val reports = newReport
    new Run(reports).ends()
    val method = new UUID(0, 6)
    reports.runStarts(Some(nodeOf))
    nodes.foreach(reports.setValued(null, _))
    reports.setPending(Seq(first), isHeld = false)
    reports.setValued(null, first)
    reports.setPending(Seq(inner), isHeld = false)
    reports.stop(Nil) shouldEqual Map(inner -> waits)
    reports.isAnyStopped shouldBe false
    // an edit has added it: it can be a node
    reports.setPending(Seq(method), isHeld = false)
    reports.stop(Nil).keySet shouldEqual Set(inner, method)
    reports.isAnyStopped shouldBe true
    // it is none, as the next run knows
    reports.runStarts(Some(nodeOf))
    reports.isAnyStopped shouldBe false
    // the function was not found
    reports.runStarts(None)
    reports.isAnyStopped shouldBe true
  }

  it should "take the outermost expression for the node if it knows none" in {
    val reports = newReport
    val run     = new Run(reports, None)
    run.begin(second, writes)
    run.begin(inner)
    reports.setValued(run.program, inner)
    run.isInterrupted()
    reports.stop(Nil) shouldEqual Map(
      second -> Stopped(true, None, canWrite = true)
    )
  }

  it should "know of a node that waits whether it wrote when it was last evaluated" in {
    val reports = newReport
    val run     = new Run(reports)
    run.evaluate(first)
    run.evaluate(second, writes)
    run.evaluate(third, writes)
    // it was changed to one that does not
    run.evaluate(third)
    run.ends()
    reports.forgetValues()
    reports.stop(nodes) shouldEqual Map(
      first  -> waits,
      second -> Stopped(false, Some(false), canWrite = true),
      third  -> waits
    )
  }

  it should "not take a value from the cache for an evaluation" in {
    val reports = newReport
    val run     = new Run(reports)
    run.evaluate(first, writes)
    // the node before it asked last
    reports.setValued(run.program, second)
    reports.setValued(run.program, first)
    run.ends()
    reports.forgetValues()
    reports.stop(List(first, second)) shouldEqual Map(
      first  -> Stopped(false, Some(false), canWrite = true),
      second -> waits
    )
  }

  it should "keep what it said of a stopped node until a run evaluates it" in {
    val reports = newReport
    val run     = new Run(reports)
    run.begin(first, writes)
    run.isInterrupted()
    val stopped = reports.stop(List(first))
    reports.stop(List(first)) shouldEqual stopped
    reports.clearStopped() shouldEqual Set(first)
    reports.isStopped(first) shouldBe false
    // which did not come to it
    reports.stop(Nil) shouldEqual Map(
      first -> Stopped(false, Some(false), canWrite = true)
    )
  }
}
