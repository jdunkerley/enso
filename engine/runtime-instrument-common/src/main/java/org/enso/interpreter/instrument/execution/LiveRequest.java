package org.enso.interpreter.instrument.execution;

import java.util.UUID;

/**
 * What a request for effects, a Live run or a node evaluated in Live, is stopped by (Note [A Stop
 * Reaches What Has Not Started] in {@code ExecuteJob}).
 *
 * @param contextId the context
 * @param interruptsBefore how many interrupts had arrived before the request, of all contexts
 */
public record LiveRequest(UUID contextId, long interruptsBefore) {}
