package org.enso.interpreter.node.callable.dispatch;

import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.Cached.Shared;
import com.oracle.truffle.api.dsl.GenerateUncached;
import com.oracle.truffle.api.dsl.NeverDefault;
import com.oracle.truffle.api.dsl.Specialization;
import com.oracle.truffle.api.frame.FrameDescriptor;
import com.oracle.truffle.api.frame.FrameSlotKind;
import com.oracle.truffle.api.frame.MaterializedFrame;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.nodes.LoopNode;
import com.oracle.truffle.api.nodes.Node;
import com.oracle.truffle.api.nodes.NodeInfo;
import com.oracle.truffle.api.nodes.RepeatingNode;
import org.enso.interpreter.node.callable.ExecuteCallNode;
import org.enso.interpreter.node.callable.ExecuteCallNodeGen;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.callable.CallerInfo;
import org.enso.interpreter.runtime.callable.function.Function;
import org.enso.interpreter.runtime.control.TailCallException;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapInsertNode;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;
import org.enso.interpreter.runtime.state.State;
import org.enso.interpreter.runtime.warning.AppendWarningNode;
import org.enso.interpreter.runtime.warning.Warning;

/**
 * A version of {@link CallOptimiserNode} that is fully prepared to handle tail calls. Tail calls
 * are handled through exceptions – whenever a tail-recursive call would be executed, an exception
 * containing the next unevaluated call and arguments is thrown instead.
 *
 * <p>This node executes the function in a loop, following all the continuations, until obtaining
 * the actual return value.
 *
 * @see TailCallException
 */
@NodeInfo(shortName = "LoopCall", description = "Handles tail-call elimination")
@GenerateUncached
public abstract class LoopingCallOptimiserNode extends CallOptimiserNode {
  LoopingCallOptimiserNode() {}

  /**
   * Creates a new instance of this node.
   *
   * @return a new instance of this node.
   */
  public static LoopingCallOptimiserNode build() {
    return LoopingCallOptimiserNodeGen.create();
  }

  /* Note [Every Tail Call's Warnings Are Kept]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Calling a function that carries warnings puts them on the call's result.
   * A tail call has no result yet when it leaves its caller, so its
   * TailCallException carries them (getWarnings) for the loop to put on the
   * loop's result. Any hop of the loop can carry some, not only the first
   * one, whose warnings are the `warnings` argument here, so the loop
   * collects them (withWarnings) and appends them once, at the end.
   *
   * An iteration whose tail call carries no warnings, nearly every one, only
   * reads a field of the exception. Hash maps are merged only when a second
   * hop carries other warnings than those collected, in the slow path behind
   * a boundary. At most EnsoContext.getWarningsLimit warnings are collected,
   * so a loop that adds a warning in each iteration stays bounded.
   */

  /**
   * Calls the provided {@code function} using the provided {@code arguments}.
   *
   * @param function the function to execute
   * @param callerInfo the caller info to pass to the function
   * @param state the state to pass to the function
   * @param arguments the arguments to {@code function}
   * @param warnings the warnings of the first call, {@code null} if it has none
   * @param loopNode a cached instance of the loop node used by this node
   * @param appendWarningNode puts the warnings of the calls on the result
   * @return the result of executing {@code function} using {@code arguments}
   */
  @Specialization
  public Object cachedDispatch(
      Function function,
      CallerInfo callerInfo,
      State state,
      Object[] arguments,
      EnsoHashMap warnings,
      @Cached(value = "createLoopNode()", uncached = "createUncachedLoopNode()") LoopNode loopNode,
      @Shared("appendWarning") @Cached AppendWarningNode appendWarningNode) {
    RepeatedCallNode repeatedCallNode = (RepeatedCallNode) loopNode.getRepeatingNode();
    VirtualFrame frame = repeatedCallNode.createFrame();
    repeatedCallNode.setNextCall(frame, function, callerInfo, arguments);
    repeatedCallNode.setState(frame, state);
    repeatedCallNode.setWarnings(frame, warnings);
    loopNode.execute(frame);
    Object result = repeatedCallNode.getResult(frame);
    EnsoHashMap allWarnings = repeatedCallNode.getWarnings(frame);
    return allWarnings == null
        ? result
        : appendWarningNode.executeAppend(null, result, allWarnings);
  }

  @Specialization(replaces = "cachedDispatch")
  @CompilerDirectives.TruffleBoundary
  public Object uncachedDispatch(
      MaterializedFrame frame,
      Function function,
      CallerInfo callerInfo,
      State state,
      Object[] arguments,
      EnsoHashMap warnings,
      @Cached ExecuteCallNode executeCallNode,
      @Shared("appendWarning") @Cached AppendWarningNode appendWarningNode) {
    while (true) {
      try {
        Object result = executeCallNode.executeCall(frame, function, callerInfo, state, arguments);
        return warnings == null ? result : appendWarningNode.executeAppend(null, result, warnings);
      } catch (TailCallException e) {
        function = e.getFunction();
        callerInfo = e.getCallerInfo();
        arguments = e.getArguments();
        warnings = withWarnings(warnings, e.getWarnings());
      }
    }
  }

  /**
   * Adds the warnings of a tail call to those of the calls before it.
   *
   * @param collected the warnings of the calls before it, {@code null} if none
   * @param added the warnings of the tail call, {@code null} if none
   * @return the warnings of all of them, {@code null} if none
   */
  private static EnsoHashMap withWarnings(EnsoHashMap collected, EnsoHashMap added) {
    // the same map comes again when a loop goes through the same function in each iteration
    if (added == null || added == collected) {
      return collected;
    }
    return collected == null ? added : mergeWarnings(collected, added);
  }

  // Note [Every Tail Call's Warnings Are Kept]
  @CompilerDirectives.TruffleBoundary
  private static EnsoHashMap mergeWarnings(EnsoHashMap collected, EnsoHashMap added) {
    var limit = EnsoContext.get(null).getWarningsLimit();
    var size = HashMapSizeNode.getUncached();
    if (size.execute(collected) >= limit) {
      return collected;
    }
    var insert = HashMapInsertNode.getUncached();
    var interop = InteropLibrary.getUncached();
    for (var warning : Warning.fromMapToArray(added)) {
      var id = warning.getSequenceId();
      if (!interop.isHashEntryExisting(collected, id)) {
        collected = insert.execute(null, collected, id, warning);
        if (size.execute(collected) >= limit) {
          break;
        }
      }
    }
    return collected;
  }

  /**
   * Creates a loop node.
   *
   * @return a loop node
   */
  @NeverDefault
  static LoopNode createLoopNode() {
    return Truffle.getRuntime().createLoopNode(RepeatedCallNode.create());
  }

  @NeverDefault
  static LoopNode createUncachedLoopNode() {
    return Truffle.getRuntime().createLoopNode(RepeatedCallNode.getUncached());
  }

  /**
   * This node handles the actually looping computation computed in a tail-recursive function. It
   * will execute the computation repeatedly and is intended to be used in the context of a Truffle
   * {@link RepeatingNode}.
   */
  public static final class RepeatedCallNode extends Node implements RepeatingNode {
    private final int resultSlotIdx;
    private final int functionSlotIdx;
    private final int argsSlotIdx;
    private final int stateSlotIdx;
    private final int callerInfoSlotIdx;
    private final int warningsSlotIdx;
    private final FrameDescriptor descriptor;
    private final boolean uncached;
    @Child private ExecuteCallNode dispatchNode;

    /** Creates a new node used for repeating a call. */
    private RepeatedCallNode(ExecuteCallNode dispatchNode, boolean uncached) {
      var descrBuilder = FrameDescriptor.newBuilder();
      functionSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO Function>", null);
      resultSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO Result>", null);
      argsSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO Arguments>", null);
      stateSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO State>", null);
      callerInfoSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO Caller Info>", null);
      warningsSlotIdx = descrBuilder.addSlot(FrameSlotKind.Object, "<TCO Warnings>", null);
      descriptor = descrBuilder.build();
      this.uncached = uncached;
      this.dispatchNode = dispatchNode;
    }

    static RepeatedCallNode getUncached() {
      return new RepeatedCallNode(ExecuteCallNodeGen.getUncached(), true);
    }

    static RepeatedCallNode create() {
      return new RepeatedCallNode(ExecuteCallNodeGen.create(), false);
    }

    private VirtualFrame createFrame() {
      return Truffle.getRuntime().createVirtualFrame(null, descriptor);
    }

    /**
     * Sets the call target for the next call made using {@code frame}.
     *
     * @param frame the stack frame for execution
     * @param function the function to execute in {@code frame}
     * @param callerInfo the caller info to pass to the function
     * @param arguments the arguments to execute {@code function} with
     */
    private void setNextCall(
        VirtualFrame frame, Function function, CallerInfo callerInfo, Object[] arguments) {
      frame.setObject(functionSlotIdx, function);
      frame.setObject(callerInfoSlotIdx, callerInfo);
      frame.setObject(argsSlotIdx, arguments);
    }

    private void setState(VirtualFrame frame, State state) {
      frame.setObject(stateSlotIdx, state);
    }

    private void setWarnings(VirtualFrame frame, EnsoHashMap warnings) {
      frame.setObject(warningsSlotIdx, warnings);
    }

    /** The warnings of the calls made so far, {@code null} if none. */
    private EnsoHashMap getWarnings(VirtualFrame frame) {
      return (EnsoHashMap) frame.getObject(warningsSlotIdx);
    }

    /**
     * Obtains the result of looping execution.
     *
     * @param frame the stack frame for execution
     * @return the result of execution in {@code frame}
     */
    public Object getResult(VirtualFrame frame) {
      return frame.getObject(resultSlotIdx);
    }

    private CallerInfo getCallerInfo(VirtualFrame frame) {
      CallerInfo result = (CallerInfo) frame.getObject(callerInfoSlotIdx);
      frame.setObject(callerInfoSlotIdx, null);
      return result;
    }

    /**
     * Generates the next call to be made during looping execution.
     *
     * @param frame the stack frame for execution
     * @return the function to be executed next in the loop
     */
    public Function getNextFunction(VirtualFrame frame) {
      Object result = frame.getObject(functionSlotIdx);
      frame.setObject(functionSlotIdx, null);
      return (Function) result;
    }

    /**
     * Generates the next state value for the looping function
     *
     * @param frame the stack frame for execution
     * @return the state to pass to the next function
     */
    public Object getNextState(VirtualFrame frame) {
      return frame.getObject(stateSlotIdx);
    }

    /**
     * Generates the next set of arguments to the looping function.
     *
     * @param frame the stack frame for execution
     * @return the arguments to be applied to the next function
     */
    public Object[] getNextArgs(VirtualFrame frame) {
      Object[] result = (Object[]) frame.getObject(argsSlotIdx);
      frame.setObject(argsSlotIdx, null);
      return result;
    }

    /**
     * Executes the node in a repeating fashion until the call is complete.
     *
     * @param frame the stack frame for execution
     * @return {@code true} if execution is continuing, {@code false} otherwise
     */
    @Override
    public boolean executeRepeating(VirtualFrame frame) {
      // The uncached loop node is adopted by no RootNode, so it is no safepoint location: Truffle
      // asserts that one is when an action pushes it as the encapsulating node (GraalPy 25.5's
      // AsyncHandler does).
      com.oracle.truffle.api.TruffleSafepoint.poll(uncached ? null : this);
      try {
        Function function = getNextFunction(frame);
        Object state = getNextState(frame);
        Object[] arguments = getNextArgs(frame);
        CallerInfo callerInfo = getCallerInfo(frame);
        frame.setObject(
            resultSlotIdx, dispatchNode.executeCall(frame, function, callerInfo, state, arguments));
        return false;
      } catch (TailCallException e) {
        setNextCall(frame, e.getFunction(), e.getCallerInfo(), e.getArguments());
        // Note [Every Tail Call's Warnings Are Kept]
        if (e.getWarnings() != null) {
          setWarnings(frame, withWarnings(getWarnings(frame), e.getWarnings()));
        }
        return true;
      }
    }
  }
}
