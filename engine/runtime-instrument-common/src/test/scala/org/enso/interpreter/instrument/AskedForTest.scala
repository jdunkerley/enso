package org.enso.interpreter.instrument

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.UUID

/** Note [A Stopped Node Waits To Be Asked For] in StoppedExpressions. */
class AskedForTest extends AnyFlatSpec with Matchers {

  private val contextId = new UUID(1, 0)
  private val node      = new UUID(0, 1)
  private val dependent = new UUID(0, 2)

  private def stopped(): ExecutionContextManager = {
    val manager = new ExecutionContextManager
    manager.create(contextId)
    manager.interrupt(contextId, 1)
    val reports = manager.getExpressionReports(contextId).get
    reports.runStarts(Some(Map(node -> node, dependent -> dependent)))
    reports.stop(Seq(node))
    manager
  }

  private def ask(
    manager: ExecutionContextManager,
    id: UUID,
    dependents: Set[UUID] = Set()
  ): Boolean =
    manager.askFor(contextId, Map(id -> None), _ => dependents, 1)

  // two contexts run at once, and either can run the hook of the request
  it should "keep a request that came after the run had started" in {
    val manager = stopped()
    ask(manager, node) shouldBe true
    val ofRun = manager.askedFor(contextId)
    ask(manager, node)
    ofRun.foreach { case (id, entry) =>
      manager.isDone(contextId, id, entry.number)
    }
    val left = manager.askedFor(contextId)
    left.keySet shouldEqual Set(node)
    manager.isAskedFor(contextId, node, ofRun(node).number) shouldBe false
    manager.isDone(contextId, node, left(node).number)
    manager.askedFor(contextId) shouldBe empty
  }

  it should "not take what depends on a request for one" in {
    val manager = stopped()
    ask(manager, node, Set(dependent))
    manager.askedFor(contextId).view.mapValues(_.isRequest).toMap shouldEqual
    Map(node -> true, dependent -> false)
    // but a request for what depends on another one stays one
    ask(manager, dependent)
    ask(manager, node, Set(dependent))
    manager.askedFor(contextId)(dependent).isRequest shouldBe true
  }

  it should "forget what was asked for before another Stop" in {
    val manager = stopped()
    ask(manager, node)
    manager.interrupt(contextId, 2)
    manager.askedFor(contextId) shouldBe empty
  }

  it should "end the hold if nothing is stopped" in {
    val manager = stopped()
    val reports = manager.getExpressionReports(contextId).get
    reports.setValued(null, node)
    ask(manager, node) shouldBe false
    manager.isHeld(contextId) shouldBe false
  }
}
