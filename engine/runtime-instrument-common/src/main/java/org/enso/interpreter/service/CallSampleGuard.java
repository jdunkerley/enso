package org.enso.interpreter.service;

import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.enso.interpreter.instrument.RuntimeCache;
import org.enso.interpreter.instrument.TypeInfo;
import org.enso.interpreter.node.callable.FunctionCallInstrumentationNode;
import org.enso.interpreter.service.ExecutionService.FunctionCallInfo;

/**
 * Keeps the runs of a context that started earlier from writing back the hosts a later run has
 * invalidated (Note [A Superseded Run Writes No Cache]). One per context.
 */
public final class CallSampleGuard {

  /* Note [A Superseded Run Writes No Cache]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A run that counts a lambda again invalidates the lambda's hosts when it
   * starts (CallSamplesOfRun.prepare). A run of the same context that started
   * before it can still be going: one a selection change aborted, whose guest
   * code goes on (#996), or one that is not cancellable at all (a Live
   * recompute). If that earlier run put a host back into the cache, the later
   * run would take it from there, never call the lambda, and answer without
   * having counted. So every run has a number, taken with its selections when
   * it starts (CallSampleSnapshot.run), and the run that invalidates hosts
   * protects them under its number, in the same critical section as the
   * invalidation. A write of a run with a smaller number to a key a later
   * run protects is dropped; every other write goes through, so an earlier
   * run keeps all its other results. The check and the write are one critical
   * section with the protection and the invalidation, so a write that passed
   * the check cannot land after the invalidation. Each run's protection lasts
   * until that run ends (`release`): a later run that replays the selection
   * of a protected host does not protect it again, so keeping only the latest
   * protection would let the earliest run write that host back while the run
   * that invalidated it is still counting (CallSampleGuardTest). Every run's
   * writes go through the guard, with or without selections (one uncontended
   * monitor per write, measured as noise), since the earlier run that writes
   * a protected host back can be one that samples nothing, such as a Live
   * recompute started before the selection.
   */

  /* Note [A Run Writes Nothing That Changed Since It Started]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The program of an aborted run goes on to its end, without the run's locks
   * (#996). Meanwhile an edit can be compiled and the values it makes old be
   * invalidated. The old program still computed them from the old code, and put
   * them back into the cache. The next run took them from there: the nodes
   * showed values of a program that was no longer there, until something else
   * invalidated them.
   *
   * The cache counts its invalidations and knows when each key was last
   * invalidated (RuntimeCache.isInvalidatedSince). A run takes the number for
   * a frame's cache before it starts the frame's program, while it has its
   * locks, and its writes to keys invalidated after that are dropped. A run that
   * is not aborted hardly meets such a key, as an edit is compiled under a lock
   * that waits for it; if it does (a later run counts calls again, see the Note
   * above), the value is computed once more by the next run.
   *
   * The number must be taken once for a run and a cache, not for each write
   * (CallSamplesOfRun.guardCache).
   *
   * The caches of the visualizations are written without the guard
   * (ExecutionService.callFunctionWithInstrument). They hold what the
   * visualization's own method computes. An edit of that method makes the
   * visualization anew, with a new cache (EnsureCompiledJob.invalidateCaches),
   * so what an old program still writes is read by nobody.
   */

  private final java.util.Map<Long, Set<UUID>> protectedByRun = new java.util.HashMap<>();

  /**
   * Writes to the cache unless a later run protects the key.
   *
   * @param key the key written
   * @param run the number of the writing run
   * @param write the write
   * @param skipped the result when the write is dropped
   * @return the result of the write, or of {@code skipped}
   */
  public synchronized <T> T write(UUID key, long run, Supplier<T> write, Supplier<T> skipped) {
    for (var protection : protectedByRun.entrySet()) {
      if (run < protection.getKey() && protection.getValue().contains(key)) {
        return skipped.get();
      }
    }
    return write.get();
  }

  /**
   * Protects the hosts a run invalidates from the writes of the runs that started before it, and
   * invalidates them, as one step.
   *
   * @param run the number of the invalidating run
   * @param keys the hosts
   * @param invalidate the invalidation
   */
  public synchronized void protect(long run, Set<UUID> keys, Runnable invalidate) {
    protectedByRun.merge(
        run,
        Set.copyOf(keys),
        (old, more) -> {
          var all = new java.util.HashSet<>(old);
          all.addAll(more);
          return Set.copyOf(all);
        });
    invalidate.run();
  }

  /**
   * Ends a run's protection: called when the run ends.
   *
   * @param run the run's number
   */
  public synchronized void release(long run) {
    protectedByRun.remove(run);
  }

  /**
   * The cache of one run, whose writes go through the guard.
   *
   * @param cache the frame's cache
   * @param run the run's number
   * @return the guarded cache
   */
  public RuntimeCache.Mutable guard(RuntimeCache.Mutable cache, long run) {
    return new Guarded(cache, this, run);
  }

  private static final class Guarded implements RuntimeCache.Mutable {
    private final RuntimeCache.Mutable cache;
    private final CallSampleGuard guard;
    private final long run;

    /** See Note [A Run Writes Nothing That Changed Since It Started]. */
    private final long startedAt;

    Guarded(RuntimeCache.Mutable cache, CallSampleGuard guard, long run) {
      this.cache = cache;
      this.guard = guard;
      this.run = run;
      this.startedAt = cache.invalidations();
    }

    private <T> T write(UUID key, Supplier<T> write, Supplier<T> skipped) {
      return guard.write(
          key, run, () -> cache.writeUnlessInvalidated(key, startedAt, write, skipped), skipped);
    }

    @Override
    public long invalidations() {
      return cache.invalidations();
    }

    @Override
    public <T> T writeUnlessInvalidated(
        UUID key, long invalidations, Supplier<T> write, Supplier<T> skipped) {
      return cache.writeUnlessInvalidated(key, invalidations, write, skipped);
    }

    @Override
    public RuntimeCache cache() {
      return cache.cache();
    }

    @Override
    public void clear() {
      cache.clear();
    }

    @Override
    public boolean isBindingExpression(UUID uuid) {
      return cache.isBindingExpression(uuid);
    }

    @Override
    public Object get(UUID key) {
      return cache.get(key);
    }

    @Override
    public RuntimeCache.CacheOfferResult offer(UUID key, Object value) {
      return write(
          key, () -> cache.offer(key, value), () -> new RuntimeCache.CacheOfferResult(true, false));
    }

    @Override
    public TypeInfo putType(UUID key, TypeInfo typeInfo) {
      return write(key, () -> cache.putType(key, typeInfo), () -> cache.getType(key));
    }

    @Override
    public TypeInfo getType(UUID key) {
      return cache.getType(key);
    }

    @Override
    public FunctionCallInfo getCall(UUID key) {
      return cache.getCall(key);
    }

    @Override
    public FunctionCallInfo putCall(UUID key, FunctionCallInfo call) {
      return write(key, () -> cache.putCall(key, call), () -> cache.getCall(key));
    }

    @Override
    public void updateEnterable(UUID key, FunctionCallInstrumentationNode.FunctionCall call) {
      write(
          key,
          () -> {
            cache.updateEnterable(key, call);
            return null;
          },
          () -> null);
    }
  }
}
