package org.enso.interpreter.service;

/**
 * Failures a test can inject into the preparation of call sampling, to show that such a failure
 * never fails the user's run (Note [Sampling Never Fails The Run] in CallSamplesOfRun). Off unless
 * the JVM starts with {@code -Denso.callSamples.enableFaults=true}, which only the
 * runtime-integration-tests set: the flag is read once, when the class is initialised, so neither a
 * running program nor guest code can turn faults on. With faults on, a test sets the system
 * property {@code enso.callSamples.fault.<name>}; the fault fires once and removes it.
 */
public final class CallSampleFaults {
  private CallSampleFaults() {}

  private static final boolean ENABLED = Boolean.getBoolean("enso.callSamples.enableFaults");

  /** The next preparation of a run's selections fails. */
  public static final String PREPARATION = "preparation";

  /** The next set-up of a run's sampling bindings fails after its session has started. */
  public static final String SAMPLING_SETUP = "setup";

  /**
   * Throws if the fault is set, removing it.
   *
   * @param name the fault
   */
  public static void fireIfSet(String name) {
    if (ENABLED && System.getProperties().remove("enso.callSamples.fault." + name) != null) {
      throw new IllegalStateException("injected call-sampling fault: " + name);
    }
  }
}
