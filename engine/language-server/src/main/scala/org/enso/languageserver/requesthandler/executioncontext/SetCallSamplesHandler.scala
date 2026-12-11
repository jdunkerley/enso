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

/** A request handler for `executionContext/setCallSamples` commands.
  *
  * @param timeout request timeout
  * @param contextRegistry a reference to the context registry.
  * @param session an object representing a client connected to the language server
  */
class SetCallSamplesHandler(
  timeout: FiniteDuration,
  contextRegistry: ActorRef,
  session: JsonSession
) extends RequestHandlerWithRetries[
      Request[
        ExecutionContextSetCallSamples.type,
        ExecutionContextSetCallSamples.Params
      ],
      ContextRegistryProtocol.SetCallSamplesResponse,
      ContextRegistryProtocol.Failure,
      ContextRegistryProtocol.SetCallSamplesRequest
    ](contextRegistry, timeout)
    with Actor
    with LazyLogging
    with UnhandledLogging {

  override protected def request(
    msg: Request[
      ExecutionApi.ExecutionContextSetCallSamples.type,
      ExecutionContextSetCallSamples.Params
    ]
  ): ContextRegistryProtocol.SetCallSamplesRequest =
    ContextRegistryProtocol.SetCallSamplesRequest(
      session,
      msg.params.contextId,
      msg.params.revision,
      msg.params.selections
    )

  override protected def positiveResponse(
    replyTo: ActorRef,
    initialMsg: Request[
      ExecutionApi.ExecutionContextSetCallSamples.type,
      ExecutionContextSetCallSamples.Params
    ],
    msg: ContextRegistryProtocol.SetCallSamplesResponse
  ): Unit =
    replyTo ! ResponseResult(
      ExecutionContextSetCallSamples,
      initialMsg.id,
      Unused
    )

  override protected def negativeResponse(
    replyTo: ActorRef,
    initialMsg: Request[
      ExecutionApi.ExecutionContextSetCallSamples.type,
      ExecutionContextSetCallSamples.Params
    ],
    error: ContextRegistryProtocol.Failure
  )(implicit ec: ExecutionContext): Unit =
    replyTo ! ResponseError(
      Some(initialMsg.id),
      RuntimeFailureMapper.mapFailure(error)
    )
}

object SetCallSamplesHandler {

  /** Creates configuration object used to create a [[SetCallSamplesHandler]].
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
    Props(new SetCallSamplesHandler(timeout, contextRegistry, rpcSession))
}
