package org.enso.interpreter.runtime;

import com.oracle.truffle.api.ThreadLocalAction;
import com.oracle.truffle.api.TruffleLanguage.Env;
import com.oracle.truffle.api.TruffleLogger;
import com.oracle.truffle.api.TruffleSafepoint;
import java.time.Duration;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.logging.Level;

/** Internal holder of all threads associated with {@link EnsoContext}. */
final class ThreadExecutors {
  /** How long a closing thread waits between two safepoints. */
  private static final Duration POLL_INTERVAL = Duration.ofMillis(50);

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

  /* Note [Idle Guest Threads End]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * When a language is used for the first time in a context with more than one
   * thread, Truffle waits until every thread in the context has passed a
   * safepoint. A guest thread that waits for work passes none: it is parked in
   * the queue of its pool, which cannot be told to poll one. So with several
   * guest threads the first look-up of a Java class, as in the first
   * `Runtime.sleep`, waited for an idle one for ever (#1111).
   *
   * So with several of them, one that has had nothing to do for a moment ends,
   * and leaves the context; the pool starts another when there is work. With one
   * guest thread, the default, no other thread runs guest code while it is
   * idle, and it stays.
   */
  private static final Duration IDLE_GUEST_THREAD = Duration.ofMillis(100);

  ScheduledExecutorService newGuestThreadPool(int cnt, String name) {
    var s = new ScheduledThreadPoolExecutor(cnt, new Factory(name, false));
    if (cnt > 1) {
      s.setKeepAliveTime(IDLE_GUEST_THREAD.toMillis(), TimeUnit.MILLISECONDS);
      s.allowCoreThreadTimeOut(true);
    }
    pools.put(s, name);
    return s;
  }

  /* Note [Closing Lets Safepoints Pass]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The thread that closes a context waits, in the context, for the guest
   * threads to end. A guest thread can itself be waiting for every thread in the
   * context to reach a safepoint: Truffle does that when a language is used for
   * the first time in a context with more than one thread, as the first look-up
   * of a Java class does. With a plain `join` or `awaitTermination` the two
   * waited for each other for ever (#1096). So a closing thread waits for guest
   * threads through `waitFor`, which polls a safepoint between short waits.
   *
   * What runs at such a safepoint, and the guest threads meanwhile, can register
   * a pool or a thread. So no wait holds the lock of `pools` or `threads`: each
   * goes over a snapshot.
   */

  public void shutdown() {
    shutdownPools();
    List<Thread> toJoin;
    synchronized (threads) {
      toJoin = List.copyOf(threads.keySet());
    }
    for (var t : toJoin) {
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

  private void shutdownPools() {
    Map<ExecutorService, String> toShutdown;
    synchronized (pools) {
      toShutdown = new HashMap<>(pools);
    }
    for (var next : toShutdown.entrySet()) {
      var p = next.getKey();
      p.shutdown();
      boolean success;
      try {
        success =
            waitFor(
                step -> p.awaitTermination(step.toNanos(), TimeUnit.NANOSECONDS),
                Duration.ofSeconds(10));
      } catch (InterruptedException ex) {
        success = false;
      }
      if (!success) {
        logger.log(Level.WARNING, "Cannot shutdown {0} thread pool", next.getValue());
      }
    }
  }

  /** A wait that says whether what it waited for has come in the given time. */
  interface TimedWait {
    boolean waitFor(Duration time) throws InterruptedException;
  }

  /**
   * Waits on a thread that closes the context, and lets safepoints pass meanwhile (Note [Closing
   * Lets Safepoints Pass]). Every caller has entered the context; on a thread that has not, there
   * is no safepoint to poll, and this only waits.
   *
   * @param wait waits for one short step
   * @param limit how long to wait in all
   * @return whether what it waited for has come
   */
  static boolean waitFor(TimedWait wait, Duration limit) throws InterruptedException {
    var start = System.nanoTime();
    while (true) {
      TruffleSafepoint.poll(null);
      var left = limit.minusNanos(System.nanoTime() - start);
      var isLast = left.compareTo(POLL_INTERVAL) <= 0;
      if (wait.waitFor(isLast ? left : POLL_INTERVAL)) {
        return true;
      }
      if (isLast) {
        return false;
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
