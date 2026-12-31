package org.enso.interpreter.runtime;

import com.oracle.truffle.api.ThreadLocalAction;
import com.oracle.truffle.api.TruffleLanguage.Env;
import com.oracle.truffle.api.TruffleLogger;
import com.oracle.truffle.api.TruffleSafepoint;
import java.time.Duration;
import java.util.Collections;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.logging.Level;

/** Internal holder of all threads associated with {@link EnsoContext}. */
final class ThreadExecutors {
  private final TruffleLogger logger;
  private final Env env;
  private final Map<ExecutorService, String> pools =
      Collections.synchronizedMap(new WeakHashMap<>());
  private final Map<Thread, String> threads = Collections.synchronizedMap(new WeakHashMap<>());
  private int threadCounter;

  ThreadExecutors(Env env, TruffleLogger logger) {
    this.env = env;
    this.logger = logger;
  }

  ExecutorService newCachedThreadPool(
      String name, boolean systemThread, int min, int max, int maxQueueSize) {
    var s =
        new ThreadPoolExecutor(
            min,
            max,
            60L,
            TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(maxQueueSize),
            new Factory(name, systemThread));
    pools.put(s, name);
    return s;
  }

  ScheduledExecutorService newScheduledThreadPool(int cnt, String name, boolean systemThread) {
    var s = Executors.newScheduledThreadPool(cnt, new Factory(name, systemThread));
    pools.put(s, name);
    return s;
  }

  public void shutdown() {
    synchronized (pools) {
      shutdownPools();
    }
    synchronized (threads) {
      for (var t : threads.keySet()) {
        try {
          // wait for threads, but don't deadlock
          if (waitFor(t::join, Duration.ofSeconds(10))) {
            continue;
          }
        } catch (InterruptedException ex) {
          logger.log(Level.FINEST, null, ex);
        }
        logger.log(Level.WARNING, "Cannot shutdown {0} thread", t.getName());
      }
    }
  }

  /** Says what keeps the context from closing. */
  void logStillRunning(Thread thread) {
    var stack = new StringBuilder();
    for (var frame : thread.getStackTrace()) {
      stack.append(System.lineSeparator()).append("    at ").append(frame);
    }
    logger.log(
        Level.WARNING,
        "Closing the context still waits for thread {0}:{1}",
        new Object[] {thread.getName(), stack});
  }

  private void shutdownPools() {
    assert Thread.holdsLock(pools);
    var it = pools.entrySet().iterator();
    while (it.hasNext()) {
      var next = it.next();
      var p = next.getKey();
      p.shutdown();
      boolean success;
      try {
        success =
            waitFor(
                limit -> p.awaitTermination(limit.toNanos(), TimeUnit.NANOSECONDS),
                Duration.ofSeconds(10));
      } catch (InterruptedException ex) {
        success = false;
      }
      if (!success) {
        logger.log(Level.WARNING, "Cannot shutdown {0} thread pool", next.getValue());
      }
    }
  }

  /* Note [Closing Lets Safepoints Pass]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The thread that closes a context waits, in the context, for the guest
   * threads to end. A guest thread can itself be waiting for every thread in the
   * context to reach a safepoint: Truffle does that when a language is used for
   * the first time in a context with more than one thread, as the first look-up
   * of a Java class does. With a plain `join` or `awaitTermination` the two
   * waited for each other for ever (#1096). So every wait of a closing thread
   * goes through `waitFor`, which lets the thread run what others ask of it at a
   * safepoint, and then waits on.
   */

  /** A wait that says whether what it waited for has come within the limit. */
  interface TimedWait {
    boolean waitFor(Duration limit) throws InterruptedException;
  }

  /**
   * Waits on a thread that has entered the context, and lets safepoints pass meanwhile (Note
   * [Closing Lets Safepoints Pass]).
   *
   * @param wait the wait, which is started again after a safepoint
   * @param limit how long to wait in all
   * @return whether what it waited for has come
   * @throws InterruptedException if the thread is interrupted, but not for a safepoint
   */
  static boolean waitFor(TimedWait wait, Duration limit) throws InterruptedException {
    var start = System.nanoTime();
    var interrupter = new SafepointInterrupter();
    Boolean hasCome =
        TruffleSafepoint.getCurrent()
            .setBlockedFunction(
                null,
                interrupter,
                w -> {
                  try {
                    return w.waitFor(limit.minusNanos(System.nanoTime() - start));
                  } catch (InterruptedException ex) {
                    if (interrupter.isForSafepoint) {
                      throw ex;
                    }
                    return null;
                  }
                },
                wait,
                null,
                null);
    if (hasCome == null) {
      throw new InterruptedException();
    }
    return hasCome;
  }

  /** Interrupts a waiting thread for a safepoint, and remembers that it did. */
  private static final class SafepointInterrupter implements TruffleSafepoint.Interrupter {
    private volatile boolean isForSafepoint;

    @Override
    public void interrupt(Thread thread) {
      isForSafepoint = true;
      thread.interrupt();
    }

    @Override
    public void resetInterrupted() {
      if (isForSafepoint) {
        isForSafepoint = false;
        Thread.interrupted();
      }
    }
  }

  /**
   * Invokes {@link Env#submitThreadLocal}.
   *
   * @param threads {@code null} or list of threads to execute action at
   * @param action the action to execute at given threads
   * @return future to check whether action has been executed
   */
  final Future<Void> submitThreadLocal(Thread[] threads, ThreadLocalAction action) {
    return env.submitThreadLocal(threads, action);
  }

  final Thread createThread(boolean systemThread, Runnable run) {
    if (systemThread) {
      var t = new Thread(run, "Enso thread #" + ++threadCounter);
      return t;
    } else {
      return env.newTruffleThreadBuilder(run).build();
    }
  }

  private final class Factory implements ThreadFactory {
    private final String prefix;
    private final AtomicInteger counter = new AtomicInteger(0);
    private final boolean system;

    Factory(String prefix, boolean systemThread) {
      this.prefix = prefix;
      this.system = systemThread;
    }

    @Override
    public Thread newThread(Runnable r) {
      var thread = createThread(system, r);
      thread.setName(prefix + "-" + counter.incrementAndGet());
      threads.put(thread, thread.getName());
      return thread;
    }
  }
}
