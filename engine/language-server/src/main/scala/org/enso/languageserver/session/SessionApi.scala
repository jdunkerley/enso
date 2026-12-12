package org.enso.languageserver.session

import org.enso.jsonrpc.{Error, HasParams, HasResult, Method}
import org.enso.languageserver.filemanager.ContentRoot

import java.util.UUID

/** The connection management JSON RPC API provided by the language server.
  * See [[https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#connection-management]]
  * for message specifications.
  */
object SessionApi {

  case object InitProtocolConnection
      extends Method("session/initProtocolConnection") {

    case class Params(clientId: UUID)

    /** @param features the optional protocol features this server
      * supports; a client that does not find a feature does not use it
      */
    case class Result(
      ensoVersion: String,
      currentEdition: String,
      contentRoots: Set[ContentRoot],
      features: Seq[String] = Features
    )

    /** The optional protocol features: `callSamples` is
      * `executionContext/setCallSamples` and `executionContext/callSamples`.
      */
    val Features: Seq[String] = Seq("callSamples")

    implicit val hasParams
      : HasParams.Aux[this.type, InitProtocolConnection.Params] =
      new HasParams[this.type] {
        type Params = InitProtocolConnection.Params
      }
    implicit val hasResult
      : HasResult.Aux[this.type, InitProtocolConnection.Result] =
      new HasResult[this.type] {
        type Result = InitProtocolConnection.Result
      }
  }

  case object SessionNotInitialisedError
      extends Error(6001, "Session not initialised")

  case object SessionAlreadyInitialisedError
      extends Error(6002, "Session already initialised")

  case object ResourcesInitializationError
      extends Error(6003, "Failed to initialize the Language Server resources")
}
