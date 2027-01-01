package org.enso.interpreter.instrument.delays;

import com.oracle.truffle.api.TruffleContext;
import org.enso.interpreter.instrument.Handler;
import org.enso.interpreter.instrument.command.CommandFactory;
import org.enso.interpreter.instrument.command.CommandFactoryImpl$;
import org.enso.interpreter.service.ExecutionService;

/** Delays commands in a context that asks for it, and is as the real handler in any other. */
public class MockHandler extends Handler {

  private volatile CommandFactory cmdFactory = CommandFactoryImpl$.MODULE$;

  @Override
  public void initializeExecutionService(
      ExecutionService executionService, TruffleContext truffleContext) {
    if (executionService.getContext().isRandomDelayedCommandExecution()) {
      cmdFactory = new MockedCommandFactory();
    }
    super.initializeExecutionService(executionService, truffleContext);
  }

  @Override
  public CommandFactory cmdFactory() {
    return cmdFactory;
  }
}
