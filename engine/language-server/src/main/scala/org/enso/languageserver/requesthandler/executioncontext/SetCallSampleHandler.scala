package org.enso.languageserver.requesthandler.executioncontext

import akka.actor.{Actor, ActorRef, Props}
import com.typesafe.scalalogging.LazyLogging
import org.enso.jsonrpc._
import org.enso.languageserver.runtime.ExecutionApi._
import org.enso.languageserver.runtime.{
  ContextRegistryProtocol,
  ExecutionApi,
  RuntimeFailureMapper
}
import org.enso.languageserver.session.JsonSession
import org.enso.languageserver.util.{
  RequestHandlerWithRetries,
  UnhandledLogging
}

import scala.concurrent.ExecutionContext
import scala.concurrent.duration.FiniteDuration

/** A request handler for `executionContext/setCallSample` commands.
  *
  * @param timeout request timeout
  * @param contextRegistry a reference to the context registry.
  * @param session an object representing a client connected to the language server
  */
class SetCallSampleHandler(
  timeout: FiniteDuration,
  contextRegistry: ActorRef,
  session: JsonSession
) extends RequestHandlerWithRetries[
      Request[
        ExecutionContextSetCallSample.type,
        ExecutionContextSetCallSample.Params
      ],
      ContextRegistryProtocol.SetCallSampleResponse,
      ContextRegistryProtocol.Failure,
      ContextRegistryProtocol.SetCallSampleRequest
    ](contextRegistry, timeout)
    with Actor
    with LazyLogging
    with UnhandledLogging {

  override protected def request(
    msg: Request[
      ExecutionApi.ExecutionContextSetCallSample.type,
      ExecutionContextSetCallSample.Params
    ]
  ): ContextRegistryProtocol.SetCallSampleRequest =
    ContextRegistryProtocol.SetCallSampleRequest(
      session,
      msg.params.contextId,
      msg.params.expressionId,
      msg.params.call
    )

  override protected def positiveResponse(
    replyTo: ActorRef,
    initialMsg: Request[
      ExecutionApi.ExecutionContextSetCallSample.type,
      ExecutionContextSetCallSample.Params
    ],
    msg: ContextRegistryProtocol.SetCallSampleResponse
  ): Unit =
    replyTo ! ResponseResult(
      ExecutionContextSetCallSample,
      initialMsg.id,
      Unused
    )

  override protected def negativeResponse(
    replyTo: ActorRef,
    initialMsg: Request[
      ExecutionApi.ExecutionContextSetCallSample.type,
      ExecutionContextSetCallSample.Params
    ],
    error: ContextRegistryProtocol.Failure
  )(implicit ec: ExecutionContext): Unit =
    replyTo ! ResponseError(
      Some(initialMsg.id),
      RuntimeFailureMapper.mapFailure(error)
    )
}

object SetCallSampleHandler {

  /** Creates configuration object used to create a [[SetCallSampleHandler]].
    *
    * @param timeout request timeout
    * @param contextRegistry a reference to the context registry.
    * @param rpcSession an object representing a client connected to the language server
    */
  def props(
    timeout: FiniteDuration,
    contextRegistry: ActorRef,
    rpcSession: JsonSession
  ): Props =
    Props(new SetCallSampleHandler(timeout, contextRegistry, rpcSession))
}
