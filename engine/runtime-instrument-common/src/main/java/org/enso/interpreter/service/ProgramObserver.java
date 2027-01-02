package org.enso.interpreter.service;

import java.util.UUID;
import org.enso.interpreter.instrument.RuntimeCache;

/**
 * Told of the program that an execution runs. All of it is called on the guest thread, within the
 * task of the program.
 */
public interface ProgramObserver {

  /**
   * The first thing the task does. If it throws, the program does not run and {@link #ends} is not
   * called.
   *
   * @param cache the cache of the frame
   * @return what the program uses for it
   */
  RuntimeCache.Mutable starts(RuntimeCache.Mutable cache);

  /** What is done with an expression that the program has come to. */
  enum Evaluation {
    /** It is evaluated, or its value is taken from the cache. */
    EVALUATE,

    /**
     * It gets an error that stands for the value of an expression that is stopped. Nobody is told
     * of it and nothing keeps it. Nothing that is evaluated uses it. Should something do so after
     * all, it gets an error, and not a wrong value.
     */
    PASS_OVER,

    /**
     * As {@link #PASS_OVER}, for a line whose value nobody can use. It gets nothing: an error there
     * ends the function.
     */
    PASS_OVER_LINE,

    /** The program ends here: it is interrupted already. */
    END
  }

  /**
   * The program has come to an expression.
   *
   * @param hasValue whether its value is in the cache
   */
  Evaluation evaluates(UUID expressionId, boolean hasValue);

  /**
   * The last thing the task does, however the program ends. The job that asked for the program can
   * be long gone (#996).
   */
  void ends();
}
