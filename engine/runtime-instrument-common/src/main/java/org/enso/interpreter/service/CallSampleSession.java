package org.enso.interpreter.service;

/**
 * Instrument bindings that the runs of one execution context keep from one run to the next while
 * the context samples lambdas (function frames). Owned by the context's state and closed when the
 * context is destroyed, its stack changes, or its sampled lambdas change.
 */
public interface CallSampleSession extends AutoCloseable {

  /** Disposes the bindings. */
  @Override
  void close();
}
