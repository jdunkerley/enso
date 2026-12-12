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
  * @param order the order the request was received in, stamped when it
  *              arrived (Note [Call Sample Requests Keep Their Arrival Order])
  */
class SetCallSamplesHandler(
  timeout: FiniteDuration,
  contextRegistry: ActorRef,
  session: JsonSession,
  order: Long
) extends RequestHandlerWithRetries[
      Request[
        ExecutionContextSetCallSamples.type,
        ExecutionContextSetCallSamples.Params
      ],
      ContextRegistryProtocol.SetCallSamplesResponse,
      ContextRegistryProtocol.Failure,
      ContextRegistryProtocol.SetCallSamplesRequest
    ](contextRegistry, timeout, 0)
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
      msg.params.selections,
      order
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

  /* Note [Call Sample Requests Keep Their Arrival Order]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Each `executionContext/setCallSamples` replaces the whole set, so the
   * last one a client sent must win. The connection's actor handles its
   * requests one at a time, in the order they arrive, but gives each to a
   * new handler actor, and the handlers can reach the runtime in another
   * order. So the connection stamps each request with a number when it
   * arrives (one counter for the whole server: it only grows, also across
   * reconnections), the stamp travels with the request to the runtime, and
   * the runtime drops a request with an older stamp than the set in force
   * (ExecutionContextManager.setCallSamples). The handler does not retry: a
   * resent request would carry its old stamp, and a later set may have
   * replaced it.
   */
  private val arrivals = new java.util.concurrent.atomic.AtomicLong()

  /** @return the stamp of a request that has just arrived */
  def nextOrder(): Long = arrivals.incrementAndGet()

  /** Creates configuration object used to create a [[SetCallSamplesHandler]].
    *
    * @param timeout request timeout
    * @param contextRegistry a reference to the context registry.
    * @param rpcSession an object representing a client connected to the language server
    * @param order the request's arrival stamp
    */
  def props(
    timeout: FiniteDuration,
    contextRegistry: ActorRef,
    rpcSession: JsonSession,
    order: Long
  ): Props =
    Props(
      new SetCallSamplesHandler(timeout, contextRegistry, rpcSession, order)
    )
}
