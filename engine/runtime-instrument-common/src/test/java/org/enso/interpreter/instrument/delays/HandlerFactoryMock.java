package org.enso.interpreter.instrument.delays;

import org.enso.interpreter.instrument.Handler;
import org.enso.interpreter.instrument.HandlerFactory;

/* Note [Delays That A Test Asks For]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * With `RuntimeOptions.INTERPRETER_RANDOM_DELAYED_COMMAND_EXECUTION` the commands that are replaced
 * in `MockedCommandFactory` are held up, so that what relies on a lucky order fails.
 *
 * `RuntimeServerInstrument` finds this factory with a `ServiceLoader`, which takes a provider from
 * the class path only if its class is in the unnamed module. The other packages of these sources
 * are packages of a named module too, and their classes are not even found at run time: the mock
 * was there, and no test was delayed. So it lives in a package of its own, and
 * `runtime-integration-tests` has these classes on its class path and exports to them the packages
 * they use. `RuntimeTextEditsTest` checks that its edits are held up.
 */

/** Makes the handler of every test of `runtime-integration-tests`. */
@org.openide.util.lookup.ServiceProvider(service = HandlerFactory.class)
public class HandlerFactoryMock extends HandlerFactory {
  @Override
  public Handler create() {
    return new MockHandler();
  }
}
