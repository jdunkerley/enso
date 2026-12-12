package org.enso.languageserver.websocket.json

import io.circe.literal._
import org.enso.languageserver.event.JsonSessionTerminated
import org.enso.languageserver.runtime.TestComponentGroups
import org.enso.languageserver.session.JsonSession
import org.enso.languageserver.websocket.json.{
  ExecutionContextJsonMessages => json
}
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.testkit.ReportLogsOnFailure

import java.util.UUID

class ContextRegistryTest extends BaseServerTest with ReportLogsOnFailure {

  /** Creates an execution context (request 1) and returns its id. */
  private def createContext(client: WsTestClient): UUID = {
    client.send(json.executionContextCreateRequest(1))
    val (requestId, contextId) =
      runtimeConnectorProbe.receiveN(1).head match {
        case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
          (requestId, contextId)
        case msg =>
          fail(s"Unexpected message: $msg")
      }
    runtimeConnectorProbe.lastSender ! Api.Response(
      requestId,
      Api.CreateContextResponse(contextId)
    )
    client.expectJson(json.executionContextCreateResponse(1, contextId))
    contextId
  }

  "ContextRegistry" must {

    "create execution context" in {
      val client = getInitialisedWsClient()
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId1) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId1)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId1))

      // check the request with optional parameter
      client.send(
        json"""
            { "jsonrpc": "2.0",
              "method": "executionContext/create",
              "id": 2,
              "params": {
                "contextId": null
              }
            }
            """
      )
      val (requestId2, contextId2) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.CreateContextResponse(contextId2)
      )
      client.expectJson(json.executionContextCreateResponse(2, contextId2))

      // check the request with optional parameter
      val contextId3 = UUID.randomUUID()
      client.send(
        json"""
            { "jsonrpc": "2.0",
              "method": "executionContext/create",
              "id": 3,
              "params": {
                "contextId": $contextId3
              }
            }
            """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(`contextId3`)) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.CreateContextResponse(contextId3)
      )
      client.expectJson(json.executionContextCreateResponse(3, contextId3))

      // check the request with optional parameter
      client.send(
        json"""
            { "jsonrpc": "2.0",
              "method": "executionContext/create",
              "id": 4,
              "params": {}
            }
            """
      )
      val (requestId4, contextId4) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId4,
        Api.CreateContextResponse(contextId4)
      )
      client.expectJson(json.executionContextCreateResponse(4, contextId4))

      // check idempotence
      client.send(json.executionContextCreateRequest(5, contextId1))
      runtimeConnectorProbe.expectNoMessage()
      client.expectJson(json.executionContextCreateResponse(5, contextId1))
    }

    "destroy execution context" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }

      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // destroy context
      client.send(json.executionContextDestroyRequest(2, contextId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.DestroyContextRequest(`contextId`)) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.DestroyContextResponse(contextId)
      )
      client.expectJson(json.ok(2))
    }

    "reply AccessDenied when destroying context it doesn't hold" in {
      val client = getInitialisedWsClient()
      client.send(json.executionContextDestroyRequest(1, UUID.randomUUID()))
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 1,
            "error" : {
              "code" : 100,
              "message" : "Access denied"
            }
          }
          """)
    }

    "reply ContextNotFound when destroying context that wasn't found" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // destroy context
      client.send(json.executionContextDestroyRequest(2, contextId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.DestroyContextRequest(`contextId`)) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.ContextNotExistError(contextId)
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 2,
            "error" : {
              "code" : 2002,
              "message" : "Context not found"
            }
          }
          """)
    }

    "push stack item" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))
    }

    "pop stack item" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // pop stack item
      client.send(json.executionContextPopRequest(3, contextId))
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.PopContextRequest(`contextId`)) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.PopContextResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    "return EmptyStackError when popping empty stack" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // pop stack item
      client.send(json.executionContextPopRequest(2, contextId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.PopContextRequest(`contextId`)) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.EmptyStackError(contextId)
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 2,
            "error" : {
              "code" : 2003,
              "message" : "Stack is empty"
            }
          }
          """)
    }

    "return InvalidStackItemError when pushing invalid item to stack" in {
      val client = getInitialisedWsClient()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push invalid item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.InvalidStackItemError(contextId)
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 2,
            "error" : {
              "code" : 2004,
              "message" : "Invalid stack item"
            }
          }
          """)
    }

    "recompute all expressions" in {
      val client = getInitialisedWsClient()

      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // recompute
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/recompute",
            "id": 3,
            "params": {
              "contextId": $contextId,
              "invalidatedExpressions": "all"
            }
          }
          """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.RecomputeContextRequest(
                  `contextId`,
                  Some(Api.InvalidatedExpressions.All()),
                  None,
                  Seq()
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.RecomputeContextResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    "recompute a list of expressions" in {
      val client = getInitialisedWsClient()

      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // recompute
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/recompute",
            "id": 3,
            "params": {
              "contextId": $contextId,
              "invalidatedExpressions": [ $expressionId ]
            }
          }
          """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.RecomputeContextRequest(
                  `contextId`,
                  Some(
                    Api.InvalidatedExpressions.Expressions(
                      Vector(`expressionId`),
                      "<ignored>"
                    )
                  ),
                  None,
                  Seq()
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.RecomputeContextResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    "recompute with expression configs" in {
      val client = getInitialisedWsClient()

      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // recompute
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/recompute",
            "id": 3,
            "params": {
              "contextId": $contextId,
              "expressionConfigs": [
                 { "expressionId":  $expressionId,
                   "executionEnvironment": "Live"
                 }
               ]
            }
          }
          """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.RecomputeContextRequest(
                  `contextId`,
                  None,
                  None,
                  Seq(
                    Api.ExpressionConfig(
                      `expressionId`,
                      Some(Api.ExecutionEnvironment.Live())
                    )
                  )
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.RecomputeContextResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    "set call samples: forward the whole set and answer null" in {
      val client    = getInitialisedWsClient()
      val contextId = createContext(client)

      val lambdaId = UUID.randomUUID()
      val otherId  = UUID.randomUUID()
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/setCallSamples",
            "id": 2,
            "params": {
              "contextId": $contextId,
              "revision": 12,
              "selections": [
                { "expressionId": $lambdaId, "call": 2 },
                { "expressionId": $otherId, "call": 1 }
              ]
            }
          }
          """
      )
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.SetCallSamplesRequest(`contextId`, 12, selections, _)
              ) =>
            selections shouldEqual Vector(
              Api.CallSampleSelection(lambdaId, 2),
              Api.CallSampleSelection(otherId, 1)
            )
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.SetCallSamplesResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // an empty set clears every selection
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/setCallSamples",
            "id": 3,
            "params": {
              "contextId": $contextId,
              "revision": 13,
              "selections": []
            }
          }
          """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.SetCallSamplesRequest(`contextId`, 13, Vector(), _)
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.SetCallSamplesResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    // round 2, item 7: the receive order is stamped when the request arrives
    "set call samples: stamp the order the requests arrive in" in {
      val client    = getInitialisedWsClient()
      val contextId = createContext(client)

      for ((revision, id) <- Seq((21, 2), (22, 3), (23, 4))) {
        client.send(
          json"""
            { "jsonrpc": "2.0",
              "method": "executionContext/setCallSamples",
              "id": $id,
              "params": {
                "contextId": $contextId,
                "revision": $revision,
                "selections": []
              }
            }
            """
        )
      }
      val received = runtimeConnectorProbe.receiveN(3).map {
        case Api.Request(_, Api.SetCallSamplesRequest(`contextId`, r, _, o)) =>
          (r, o)
        case msg =>
          fail(s"Unexpected message: $msg")
      }
      val orders = received.sortBy(_._1).map(_._2)
      all(orders) should be > 0L
      orders shouldEqual orders.sorted
      orders.distinct.size shouldEqual 3
    }

    "set call samples: answer an invalid call with 2008" in {
      val client    = getInitialisedWsClient()
      val contextId = createContext(client)

      val lambdaId = UUID.randomUUID()
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/setCallSamples",
            "id": 2,
            "params": {
              "contextId": $contextId,
              "revision": 1,
              "selections": [ { "expressionId": $lambdaId, "call": 0 } ]
            }
          }
          """
      )
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.SetCallSamplesRequest(`contextId`, 1, _, _)
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.InvalidCallSampleError(contextId, lambdaId, "call 0 is below 1")
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 2,
            "error" : {
              "code" : 2008,
              "message" : "Invalid call sample: call 0 is below 1"
            }
          }
          """)
    }

    "set call samples: reply AccessDenied for a context it doesn't hold" in {
      val client = getInitialisedWsClient()
      client.send(
        json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/setCallSamples",
            "id": 1,
            "params": {
              "contextId": ${UUID.randomUUID()},
              "revision": 1,
              "selections": [ { "expressionId": ${UUID
          .randomUUID()}, "call": 1 } ]
            }
          }
          """
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id" : 1,
            "error" : {
              "code" : 100,
              "message" : "Access denied"
            }
          }
          """)
      runtimeConnectorProbe.expectNoMessage()
    }

    "send call samples with values in the expression update shape" in {
      val client    = getInitialisedWsClient()
      val contextId = createContext(client)

      val lambdaId = UUID.randomUUID()
      val bodyId   = UUID.randomUUID()
      val skipped  = UUID.randomUUID()
      val emptyId  = UUID.randomUUID()
      system.eventStream.publish(
        Api.CallSamplesUpdate(
          contextId,
          12,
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
                  skipped,
                  Api.UnavailableReason.NotExecuted()
                )
              )
            ),
            Api.CallSample(
              emptyId,
              5,
              Api.CallSampleStatus.NotReached(),
              42,
              3,
              0,
              None,
              Vector(),
              Vector()
            )
          )
        )
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "method": "executionContext/callSamples",
            "params": {
              "contextId": $contextId,
              "revision": 12,
              "samples": [
                {
                  "expressionId": $lambdaId,
                  "requestedCall": 2,
                  "status": "sampled",
                  "snapshot": 41,
                  "totalCalls": 3,
                  "failedCalls": 1,
                  "firstFailedCall": 2,
                  "values": [
                    {
                      "expressionId": $bodyId,
                      "type": [ "Number" ],
                      "hiddenType": [],
                      "methodCall": null,
                      "profilingInfo": [
                        { "ExecutionTime": { "nanoTime": 5 } }
                      ],
                      "fromCache": false,
                      "payload": {
                        "type": "Value",
                        "warnings": null,
                        "functionSchema": null
                      }
                    }
                  ],
                  "unavailable": [
                    { "expressionId": $skipped, "reason": "notExecuted" }
                  ]
                },
                {
                  "expressionId": $emptyId,
                  "requestedCall": 5,
                  "status": "notReached",
                  "snapshot": 42,
                  "totalCalls": 3,
                  "failedCalls": 0
                }
              ]
            }
          }
          """)
    }

    "set execution environment" in {
      val client = getInitialisedWsClient()

      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // push stack item
      val expressionId = UUID.randomUUID()
      client.send(json.executionContextPushRequest(2, contextId, expressionId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.PushContextRequest(
                  `contextId`,
                  Api.StackItem.LocalCall(`expressionId`),
                  _
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.PushContextResponse(contextId)
      )
      client.expectJson(json.ok(2))

      // recompute
      client.send(
        json"""
              { "jsonrpc": "2.0",
                "method": "executionContext/setExecutionEnvironment",
                "id": 3,
                "params": {
                  "contextId": $contextId,
                  "executionEnvironment": "Live"
                }
              }
              """
      )
      val requestId3 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(
                requestId,
                Api.SetExecutionEnvironmentRequest(
                  `contextId`,
                  Api.ExecutionEnvironment.Live()
                )
              ) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId3,
        Api.SetExecutionEnvironmentResponse(contextId)
      )
      client.expectJson(json.ok(3))
    }

    // `executionContext/executeExpression` was removed as a JSON-RPC method;
    // one-shot expression evaluation now flows through the vis subdoc +
    // `VisualizationBridgeActor` (exercised in `VisualizationBridgeActorSpec`).

    "get component groups" in {
      val client = getInitialisedWsClient()

      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }
      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // get component groups
      client.send(json.executionContextGetComponentGroupsRequest(2, contextId))
      val requestId2 =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.GetComponentGroupsRequest()) =>
            requestId
          case msg =>
            fail(s"Unexpected message: $msg")
        }

      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId2,
        Api.GetComponentGroupsResponse(
          TestComponentGroups.standardBase.toVector
        )
      )
      client.expectJson(json"""
          { "jsonrpc": "2.0",
            "id": 2,
            "result": {
              "componentGroups": [
                {
                  "library" : "Standard.Base",
                  "name" : "Input",
                  "exports" : [
                    {
                      "name" : "Standard.Base.File.new"
                    },
                    {
                      "name" : "Standard.Database.Connection.Database.connect"
                    }
                  ]
                }
              ]
            }
          }
          """)
    }

    "destroy execution context when client disconnected" in {
      val (client, clientId) = getInitialisedWsClientAndId()
      // create context
      client.send(json.executionContextCreateRequest(1))
      val (requestId1, contextId) =
        runtimeConnectorProbe.receiveN(1).head match {
          case Api.Request(requestId, Api.CreateContextRequest(contextId)) =>
            (requestId, contextId)
          case msg =>
            fail(s"Unexpected message: $msg")
        }

      runtimeConnectorProbe.lastSender ! Api.Response(
        requestId1,
        Api.CreateContextResponse(contextId)
      )
      client.expectJson(json.executionContextCreateResponse(1, contextId))

      // destroy context
      system.eventStream.publish(
        JsonSessionTerminated(JsonSession(clientId, client.actorRef()))
      )
      runtimeConnectorProbe.receiveN(1).head match {
        case Api.Request(_, Api.DestroyContextRequest(`contextId`)) =>
          succeed
        case msg =>
          fail(s"Unexpected message: $msg")
      }
    }

  }

}
