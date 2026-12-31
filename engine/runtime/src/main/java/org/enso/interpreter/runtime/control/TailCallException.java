package org.enso.interpreter.runtime.control;

import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.exception.AbstractTruffleException;
import com.oracle.truffle.api.frame.MaterializedFrame;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.nodes.ControlFlowException;
import org.enso.interpreter.node.callable.dispatch.LoopingCallOptimiserNode;
import org.enso.interpreter.node.callable.dispatch.LoopingCallOptimiserNodeGen;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.callable.CallerInfo;
import org.enso.interpreter.runtime.callable.function.Function;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapInsertAllNode;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;
import org.enso.interpreter.runtime.state.State;
import org.enso.interpreter.runtime.warning.Warning;

/**
 * Used to model the switch of control-flow from standard stack-based execution to looping.
 *
 * <p>This is used as part of the tail-call optimisation functionality in the interpreter.
 */
public class TailCallException extends ControlFlowException {
  private final Function function;
  private final CallerInfo callerInfo;
  private final Object[] arguments;

  /**
   * May be null.
   *
   * @see org.enso.interpreter.runtime.warning.WithWarnings#warnings
   */
  private final EnsoHashMap warnings;

  /** The outcome of {@link #callOnce}: a value, or the exception it threw. Null before the call. */
  private Object result;

  private AbstractTruffleException failure;

  /**
   * Creates a new exception containing the necessary data to continue computation.
   *
   * @param function the function to execute in a loop
   * @param callerInfo the caller execution context
   * @param arguments the arguments to {@code function}
   */
  public TailCallException(Function function, CallerInfo callerInfo, Object[] arguments) {
    this.function = function;
    this.callerInfo = callerInfo;
    this.arguments = arguments;
    this.warnings = null;
  }

  private TailCallException(
      Function function, CallerInfo callerInfo, Object[] arguments, EnsoHashMap warnings) {
    this.function = function;
    this.callerInfo = callerInfo;
    this.arguments = arguments;
    this.warnings = warnings;
  }

  /**
   * Creates a new exception containing the necessary data to continue computation.
   *
   * @param origin the original tail call exception
   * @param warnings warnings to add to those the original exception carries
   */
  public TailCallException(TailCallException origin, EnsoHashMap warnings) {
    this(
        origin.getFunction(),
        origin.getCallerInfo(),
        origin.getArguments(),
        mergeWarnings(warnings, origin.getWarnings()));
  }

  /**
   * Adds the warnings of a tail call to those of the calls before it. See Note [Every Tail Call's
   * Warnings Are Kept] in {@link LoopingCallOptimiserNode}.
   *
   * @param collected the warnings of the calls before it, {@code null} if none
   * @param added the warnings of the tail call, {@code null} if none
   * @return the warnings of all of them, up to the warnings limit; {@code null} if none
   */
  public static EnsoHashMap mergeWarnings(EnsoHashMap collected, EnsoHashMap added) {
    // the same map comes again when a loop goes through the same function in each iteration
    if (added == null || added == collected) {
      return collected;
    }
    return collected == null ? added : mergeDistinct(collected, added);
  }

  @CompilerDirectives.TruffleBoundary
  private static EnsoHashMap mergeDistinct(EnsoHashMap collected, EnsoHashMap added) {
    var room =
        EnsoContext.get(null).getWarningsLimit() - HashMapSizeNode.getUncached().execute(collected);
    if (room <= 0) {
      return collected;
    }
    var interop = InteropLibrary.getUncached();
    for (var warning : Warning.fromMapToArray(added)) {
      if (!interop.isHashEntryExisting(collected, warning.getSequenceId())) {
        return HashMapInsertAllNode.getUncached().executeInsertAll(null, collected, added, room);
      }
    }
    return collected;
  }

  /**
   * Gets the function to execute.
   *
   * @return the {@link Function} awaiting execution
   */
  public Function getFunction() {
    return function;
  }

  /**
   * Gets the arguments for the function.
   *
   * @return the arguments for the associated {@link Function}
   */
  public Object[] getArguments() {
    return arguments;
  }

  /**
   * Gets the caller info to pass to the function.
   *
   * @return the state to pass for next call
   */
  public CallerInfo getCallerInfo() {
    return callerInfo;
  }

  /**
   * Gets the warnings that should be appended to the result of calling the function.
   *
   * @return the warnings to be appended to the result of the call, or null if empty
   */
  public EnsoHashMap getWarnings() {
    return warnings;
  }

  /**
   * Makes the call, and the tail calls it ends in, as the loop that catches this exception would.
   * This is the slow path, for code outside of the interpreter's nodes that needs the value.
   *
   * <p>The call is made once: when it has returned or thrown a guest exception, calling this method
   * again has the same outcome without running anything. Whoever calls it must not let this
   * exception go on to the loop.
   *
   * @param frame the frame to call from
   * @param state the state to pass to the function
   * @return the result of the call, with the warnings of the called function
   */
  @CompilerDirectives.TruffleBoundary
  public Object callOnce(MaterializedFrame frame, State state) {
    if (failure != null) {
      throw failure;
    }
    if (result == null) {
      try {
        result =
            LoopingCallOptimiserNodeGen.getUncached()
                .executeDispatch(frame, function, callerInfo, state, arguments, warnings);
      } catch (AbstractTruffleException ex) {
        failure = ex;
        throw ex;
      }
    }
    return result;
  }
}
