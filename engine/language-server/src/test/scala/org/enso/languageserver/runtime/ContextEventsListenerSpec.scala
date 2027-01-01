package org.enso.languageserver.runtime

import akka.actor.{ActorRef, ActorSystem}
import akka.testkit.{ImplicitSender, TestKit, TestProbe}
import io.circe.syntax._
import org.apache.commons.io.FileUtils
import org.enso.runner.common.ProfilingConfig
import org.enso.languageserver.boot.StartupConfig
import org.enso.languageserver.data._
import org.enso.languageserver.filemanager.{
  ContentRoot,
  ContentRootManager,
  ContentRootManagerActor,
  ContentRootManagerWrapper,
  ContentRootWithFile
}
import org.enso.languageserver.runtime.ContextRegistryProtocol._
import org.enso.languageserver.search.Suggestions
import org.enso.languageserver.session.JsonSession
import org.enso.languageserver.session.SessionRouter.DeliverToJsonController
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.testkit.{ReportLogsOnFailure, RetrySpec}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpecLike

import java.nio.file.Files
import java.util.UUID
import scala.concurrent.duration._

class ContextEventsListenerSpec
    extends TestKit(ActorSystem("TestSystem"))
    with ImplicitSender
    with AnyWordSpecLike
    with Matchers
    with BeforeAndAfterAll
    with RetrySpec
    with ReportLogsOnFailure {

  override def afterAll(): Unit = {
    TestKit.shutdownActorSystem(system, verifySystemShutdown = true)
    super.afterAll()
  }

  "ContextEventsListener" should {

    "not send empty updates" taggedAs Retry in withEventsListener {
      (_, _, router, _, _) =>
        router.expectNoMessage()
    }

    "send expression updates" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        val methodPointer = Api.MethodPointer(
          Suggestions.method.module,
          Suggestions.method.selfType,
          Suggestions.method.name
        )
        val methodCall = Api.MethodCall(methodPointer)
        listener ! Api.ExpressionUpdates(
          contextId,
          Set(
            Api.ExpressionUpdate(
              Suggestions.method.externalId.get,
              Some(
                Api.ExpressionType(
                  Vector(Suggestions.method.returnType),
                  Vector(Suggestions.method.selfType)
                )
              ),
              Some(methodCall),
              Vector(),
              false,
              true,
              Api.ExpressionUpdate.Payload.Value(
                functionSchema = Some(
                  Api.FunctionSchema(methodPointer, Vector(1))
                )
              )
            )
          )
        )

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ContextRegistryProtocol.ExpressionUpdatesNotification(
              contextId,
              Vector(
                ContextRegistryProtocol.ExpressionUpdate(
                  Suggestions.method.externalId.get,
                  Vector(Suggestions.method.returnType),
                  Vector(Suggestions.method.selfType),
                  Some(toProtocolMethodCall(methodCall)),
                  Vector(),
                  false,
                  ContextRegistryProtocol.ExpressionUpdate.Payload
                    .Value(
                      None,
                      Some(
                        ContextRegistryProtocol.ExpressionUpdate.Payload.Value
                          .FunctionSchema(
                            toProtocolMethodPointer(methodPointer),
                            Vector(1)
                          )
                      )
                    )
                )
              )
            )
          )
        )
    }

    "send dataflow error updates" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        listener ! Api.ExpressionUpdates(
          contextId,
          Set(
            Api.ExpressionUpdate(
              Suggestions.method.externalId.get,
              None,
              None,
              Vector(),
              false,
              true,
              Api.ExpressionUpdate.Payload.DataflowError(
                Seq(Suggestions.function.externalId.get)
              )
            )
          )
        )

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ContextRegistryProtocol.ExpressionUpdatesNotification(
              contextId,
              Vector(
                ContextRegistryProtocol.ExpressionUpdate(
                  Suggestions.method.externalId.get,
                  Vector(),
                  Vector(),
                  None,
                  Vector(),
                  false,
                  ContextRegistryProtocol.ExpressionUpdate.Payload
                    .DataflowError(Seq(Suggestions.function.externalId.get))
                )
              )
            )
          )
        )
    }

    "send runtime error updates" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        listener ! Api.ExpressionUpdates(
          contextId,
          Set(
            Api.ExpressionUpdate(
              Suggestions.method.externalId.get,
              None,
              None,
              Vector(),
              false,
              false,
              Api.ExpressionUpdate.Payload.Panic("Method failure", Seq())
            )
          )
        )

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ContextRegistryProtocol.ExpressionUpdatesNotification(
              contextId,
              Vector(
                ContextRegistryProtocol.ExpressionUpdate(
                  Suggestions.method.externalId.get,
                  Vector(),
                  Vector(),
                  None,
                  Vector(),
                  false,
                  ContextRegistryProtocol.ExpressionUpdate.Payload
                    .Panic("Method failure", Seq())
                )
              )
            )
          )
        )
    }

    "send expression updates grouped" taggedAs Retry in withEventsListener(
      0.seconds
    ) { (clientId, contextId, router, _, listener) =>
      listener ! Api.ExpressionUpdates(
        contextId,
        Set(
          Api.ExpressionUpdate(
            Suggestions.method.externalId.get,
            None,
            None,
            Vector(),
            false,
            false,
            Api.ExpressionUpdate.Payload.Value()
          )
        )
      )

      listener ! Api.ExpressionUpdates(
        contextId,
        Set(
          Api.ExpressionUpdate(
            Suggestions.local.externalId.get,
            None,
            None,
            Vector(),
            false,
            false,
            Api.ExpressionUpdate.Payload.Value()
          )
        )
      )

      listener ! ContextEventsListener.RunExpressionUpdates

      router.expectMsg(
        DeliverToJsonController(
          clientId,
          ExpressionUpdatesNotification(
            contextId,
            Vector(
              ContextRegistryProtocol.ExpressionUpdate(
                Suggestions.method.externalId.get,
                Vector(),
                Vector(),
                None,
                Vector(),
                false,
                ContextRegistryProtocol.ExpressionUpdate.Payload
                  .Value(None, None)
              ),
              ContextRegistryProtocol.ExpressionUpdate(
                Suggestions.local.externalId.get,
                Vector(),
                Vector(),
                None,
                Vector(),
                false,
                ContextRegistryProtocol.ExpressionUpdate.Payload
                  .Value(None, None)
              )
            )
          )
        )
      )
    }

    // Oneshot visualization tests removed: `executeExpression` and every
    // attach/modify/detach variant now flow through the vis subdoc +
    // `VisualizationBridgeActor`, so `ContextEventsListener` no longer has
    // any visualization-related code paths.

    "send execution failed notification" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        val message = "Test execution failed"
        listener ! Api.ExecutionFailed(
          contextId,
          Api.ExecutionResult.Failure(message, None)
        )

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ExecutionFailedNotification(
              contextId,
              ExecutionFailure(
                message,
                None
              )
            )
          )
        )
    }

    "send call samples at once, with the values in the expression update shape" taggedAs Retry in withEventsListener(
      0.seconds
    ) { (clientId, contextId, router, _, listener) =>
      val lambdaId = UUID.randomUUID()
      val bodyId   = UUID.randomUUID()
      val otherId  = UUID.randomUUID()
      // a pending expression update does not hold the call samples back
      listener ! Api.ExpressionUpdates(
        contextId,
        Set(
          Api.ExpressionUpdate(
            Suggestions.local.externalId.get,
            None,
            None,
            Vector(),
            false,
            false,
            Api.ExpressionUpdate.Payload.Value()
          )
        )
      )
      listener ! Api.CallSamplesUpdate(
        contextId,
        7,
        Vector(
          Api.CallSample(
            lambdaId,
            2,
            Api.CallSampleStatus.Sampled(),
            41,
            3,
            1,
            Some(2),
            Vector(
              Api.ExpressionUpdate(
                bodyId,
                Some(Api.ExpressionType(Vector("Number"), Vector())),
                None,
                Vector(Api.ProfilingInfo.ExecutionTime(5)),
                false,
                true,
                Api.ExpressionUpdate.Payload.Value()
              )
            ),
            Vector(
              Api.UnavailableValue(
                otherId,
                Api.UnavailableReason.TailCall()
              )
            )
          ),
          Api.CallSample(
            otherId,
            1,
            Api.CallSampleStatus.NotEvaluated(),
            42,
            0,
            0,
            None,
            Vector(),
            Vector()
          )
        )
      )

      router.expectMsg(
        DeliverToJsonController(
          clientId,
          CallSamplesNotification(
            contextId,
            7,
            Vector(
              ContextRegistryProtocol.CallSample(
                lambdaId,
                2,
                "sampled",
                41,
                3,
                1,
                Some(2),
                Some(
                  Vector(
                    ContextRegistryProtocol.ExpressionUpdate(
                      bodyId,
                      Vector("Number"),
                      Vector(),
                      None,
                      Vector(ProfilingInfo.ExecutionTime(5)),
                      false,
                      ContextRegistryProtocol.ExpressionUpdate.Payload
                        .Value(None, None)
                    )
                  )
                ),
                Some(
                  Vector(
                    ContextRegistryProtocol
                      .UnavailableValue(otherId, "tailCall")
                  )
                )
              ),
              ContextRegistryProtocol.CallSample(
                otherId,
                1,
                "notEvaluated",
                42,
                0,
                0,
                None,
                None,
                None
              )
            )
          )
        )
      )
      // the expression updates go out with the next batch, as before
      listener ! ContextEventsListener.RunExpressionUpdates
      router.expectMsgPF() {
        case DeliverToJsonController(
              `clientId`,
              _: ExpressionUpdatesNotification
            ) =>
      }
    }

    "send execution complete notification" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        listener ! Api.ExecutionComplete(contextId)

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ExecutionCompleteNotification(contextId)
          )
        )
    }

    "send the start of an execution" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        listener ! Api.ExecutionStarted(contextId, writes = true)
        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ExecutionStartedNotification(contextId, writes = true)
          )
        )
    }

    "send the stopped expressions before the end of an execution" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        def update(payload: Api.ExpressionUpdate.Payload) =
          Api.ExpressionUpdate(
            Suggestions.method.externalId.get,
            None,
            None,
            Vector(),
            false,
            false,
            payload
          )
        val stopped = Api.ExpressionUpdate.Payload.Stopped(true, None, true)
        listener ! Api.ExpressionUpdates(contextId, Set(update(stopped)))
        listener ! Api.ExecutionEnded(contextId, wasStopped = true)

        val payloads = router.expectMsgPF() {
          case DeliverToJsonController(
                `clientId`,
                ExpressionUpdatesNotification(`contextId`, updates)
              ) =>
            updates.map(_.payload)
        }
        payloads shouldEqual Vector(
          ContextRegistryProtocol.ExpressionUpdate.Payload
            .Stopped(true, None, true)
        )
        payloads.map(_.asJson.noSpaces) shouldEqual Vector(
          """{"type":"Stopped","wasRunning":true,"written":null,"canWrite":true}"""
        )
        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ExecutionEndedNotification(contextId, wasStopped = true)
          )
        )
    }

    "send execution update notification" taggedAs Retry in withEventsListener {
      (clientId, contextId, router, _, listener) =>
        val message = "Test execution failed"
        listener ! Api.ExecutionUpdate(
          contextId,
          Seq(Api.ExecutionResult.Diagnostic.error(message))
        )

        router.expectMsg(
          DeliverToJsonController(
            clientId,
            ExecutionDiagnosticNotification(
              contextId,
              Seq(
                ExecutionDiagnostic(
                  ExecutionDiagnosticKinds.Error,
                  Some(message),
                  None,
                  None,
                  None,
                  Vector()
                )
              )
            )
          )
        )
    }

  }

  def newConfig(root: ContentRootWithFile): Config = {
    Config(
      root,
      FileManagerConfig(timeout = 3.seconds),
      PathWatcherConfig(),
      ExecutionContextConfig(requestTimeout = 3.seconds),
      ProjectDirectoriesConfig.initialize(root.file),
      ProfilingConfig.none(),
      StartupConfig()
    )
  }

  def newJsonSession(clientId: UUID): JsonSession =
    JsonSession(clientId, TestProbe().ref)

  def withEventsListener(
    test: (UUID, UUID, TestProbe, TestProbe, ActorRef) => Any
  ): Unit =
    withEventsListener(100.millis)(test)

  def withEventsListener(updatesSendRate: FiniteDuration)(
    test: (UUID, UUID, TestProbe, TestProbe, ActorRef) => Any
  ): Unit = {
    val testContentRoot = Files.createTempDirectory(null).toRealPath()
    sys.addShutdownHook(FileUtils.deleteQuietly(testContentRoot.toFile))
    val config = newConfig(
      ContentRootWithFile(
        ContentRoot.Project(UUID.randomUUID()),
        testContentRoot.toFile
      )
    )
    val clientId        = UUID.randomUUID()
    val contextId       = UUID.randomUUID()
    val router          = TestProbe("session-router")
    val contextRegistry = TestProbe("context-registry")

    val contentRootManagerActor =
      system.actorOf(ContentRootManagerActor.props(config))
    val contentRootManagerWrapper: ContentRootManager =
      new ContentRootManagerWrapper(config, contentRootManagerActor)
    val listener = contextRegistry.childActorOf(
      ContextEventsListener.props(
        RuntimeFailureMapper(contentRootManagerWrapper),
        newJsonSession(clientId),
        contextId,
        router.ref,
        updatesSendRate
      )
    )

    try test(clientId, contextId, router, contextRegistry, listener)
    finally {
      system.stop(listener)
    }
  }

  def toProtocolMethodCall(methodCall: Api.MethodCall): MethodCall =
    MethodCall(
      toProtocolMethodPointer(methodCall.methodPointer),
      methodCall.notAppliedArguments
    )

  def toProtocolMethodPointer(methodPointer: Api.MethodPointer): MethodPointer =
    MethodPointer(
      methodPointer.module,
      methodPointer.definedOnType,
      methodPointer.name
    )
}
