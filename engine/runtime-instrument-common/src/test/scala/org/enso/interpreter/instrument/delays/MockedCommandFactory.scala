package org.enso.interpreter.instrument.delays

import org.enso.interpreter.instrument.command.{Command, CommandFactory}
import org.enso.polyglot.runtime.Runtime.Api

/** Holds up every other edit and every other attach of a visualization, the
  * first of each included (Note [Delays That A Test Asks For] in
  * HandlerFactoryMock).
  */
class MockedCommandFactory extends CommandFactory {

  private var editRequestCounter         = 0
  private var attachVisualizationCounter = 0

  override def createCommand(request: Api.Request): Command = {
    request.payload match {
      case payload: Api.EditFileNotification =>
        val cmd = new SlowEditFileCmd(payload, editRequestCounter % 2 == 0)
        editRequestCounter += 1
        cmd
      case payload: Api.AttachVisualization =>
        val cmd = new SlowAttachVisualizationCmd(
          request.requestId,
          payload,
          attachVisualizationCounter % 2 == 0
        )
        attachVisualizationCounter += 1
        cmd
      case _ =>
        super.createCommand(request)
    }
  }

}
