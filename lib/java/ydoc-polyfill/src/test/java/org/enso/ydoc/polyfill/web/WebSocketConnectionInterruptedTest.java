package org.enso.ydoc.polyfill.web;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import io.helidon.webclient.websocket.WsClient;
import io.helidon.websocket.WsListener;
import io.helidon.websocket.WsSession;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.BlockingDeque;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.graalvm.polyglot.HostAccess;
import org.junit.Test;

public class WebSocketConnectionInterruptedTest {

  /** The connection's thread is interrupted while it waits for the executor. */
  @Test
  public void interruptThreadBeforeExecution() throws Exception {
    connectThroughAnInterruptingExecutor(new MockExecutor(false), "");
  }

  /**
   * The answer is there before the thread asks for it, so its wait never sees the interrupt. The
   * server's {@code verifyClient} is waited for in the same way.
   */
  @Test
  public void interruptThreadAfterExecution() throws Exception {
    connectThroughAnInterruptingExecutor(new MockExecutor(true), ", verifyClient: () => undefined");
  }

  private void connectThroughAnInterruptingExecutor(MockExecutor mockExecutor, String serverOptions)
      throws Exception {
    var port = TimedLock.freePort();
    var ctx = WebEnvironment.createContext(HostAccess.ALL).build();
    WebEnvironment.initialize(ctx, mockExecutor);
    var server =
        """
        let ret = [ null ]
        let wss = new WebSocketServer({host: 'localhost', port: %d%s});
        wss.onconnect = function() {
          ret[0] = "Successfully connected";
        };
        wss.start();
        ret
        """
            .formatted(port, serverOptions);
    // Waits until the server listens, and fails here if creating it throws.
    var res = onExecutor(mockExecutor, () -> ctx.eval("js", server));

    {
      var opened = new TimedLock();
      var listener =
          new WsListener() {
            @Override
            public void onOpen(WsSession session) {
              opened.release();
            }
          };
      WsClient.builder().build().connect("ws://localhost:" + port, listener);
      opened.acquire(1);
    }
    // `onconnect` runs once the server side has opened the socket, which may be just after the
    // client sees it open, so poll.
    String connected = null;
    for (var attempt = 0; connected == null && attempt < 100; attempt++) {
      if (attempt > 0) {
        Thread.sleep(50);
      }
      connected =
          onExecutor(
              mockExecutor,
              () -> {
                assertTrue("It is an array", res.hasArrayElements());
                assertEquals(1, res.getArraySize());
                return res.getArrayElement(0).asString();
              });
    }
    assertEquals("Successfully connected", connected);
  }

  /**
   * Runs {@code task} on the executor's thread, which all JS uses, and waits for it. A task that
   * throws fails the test, and leaves that thread alive.
   */
  private static <T> T onExecutor(MockExecutor executor, Callable<T> task) throws Exception {
    var result = new CompletableFuture<T>();
    executor.execute(
        () -> {
          try {
            result.complete(task.call());
          } catch (Throwable t) {
            result.completeExceptionally(t);
          }
        });
    return result.get(TimedLock.TIMEOUT_SECONDS, TimeUnit.SECONDS);
  }

  private static final class MockExecutor implements ScheduledExecutorService, Runnable {
    private final Thread thread;
    private final BlockingDeque<Runnable> run = new LinkedBlockingDeque<>();
    private final boolean answerFirst;

    /**
     * @param answerFirst whether a submitted task is done before its submitter is interrupted, or
     *     runs only once the submitter's wait has seen the interrupt
     */
    public MockExecutor(boolean answerFirst) {
      this.answerFirst = answerFirst;
      thread = Thread.ofPlatform().name("mock executor").start(this);
    }

    @Override
    public void run() {
      for (; ; ) {
        Runnable r;
        try {
          r = run.takeFirst();
        } catch (InterruptedException ex) {
          ex.printStackTrace();
          continue;
        }
        r.run();
      }
    }

    @Override
    public void execute(Runnable command) {
      run.add(command);
    }

    @Override
    public <T> Future<T> submit(Callable<T> clbl) {
      var f = new CompletableFuture<T>();
      var submitter = Thread.currentThread();
      if (!answerFirst) {
        submitter.interrupt();
      }
      execute(
          () -> {
            // The wait that sees the interrupt clears it.
            while (!answerFirst && submitter.isInterrupted()) {
              Thread.onSpinWait();
            }
            try {
              var r = clbl.call();
              f.complete(r);
            } catch (Throwable t) {
              f.completeExceptionally(t);
            }
          });
      if (answerFirst) {
        while (!f.isDone()) {
          Thread.onSpinWait();
        }
        submitter.interrupt();
      }
      return f;
    }

    @Override
    public ScheduledFuture<?> schedule(Runnable r, long l, TimeUnit tu) {
      throw new UnsupportedOperationException();
    }

    @Override
    public <V> ScheduledFuture<V> schedule(Callable<V> clbl, long l, TimeUnit tu) {
      throw new UnsupportedOperationException();
    }

    @Override
    public ScheduledFuture<?> scheduleAtFixedRate(Runnable r, long l, long l1, TimeUnit tu) {
      throw new UnsupportedOperationException();
    }

    @Override
    public ScheduledFuture<?> scheduleWithFixedDelay(Runnable r, long l, long l1, TimeUnit tu) {
      throw new UnsupportedOperationException();
    }

    @Override
    public void shutdown() {
      throw new UnsupportedOperationException();
    }

    @Override
    public List<Runnable> shutdownNow() {
      throw new UnsupportedOperationException();
    }

    @Override
    public boolean isShutdown() {
      throw new UnsupportedOperationException();
    }

    @Override
    public boolean isTerminated() {
      throw new UnsupportedOperationException();
    }

    @Override
    public boolean awaitTermination(long l, TimeUnit tu) throws InterruptedException {
      throw new UnsupportedOperationException();
    }

    @Override
    public <T> Future<T> submit(Runnable r, T t) {
      throw new UnsupportedOperationException();
    }

    @Override
    public Future<?> submit(Runnable r) {
      throw new UnsupportedOperationException();
    }

    @Override
    public <T> List<Future<T>> invokeAll(Collection<? extends Callable<T>> tasks)
        throws InterruptedException {
      throw new UnsupportedOperationException();
    }

    @Override
    public <T> List<Future<T>> invokeAll(
        Collection<? extends Callable<T>> clctn, long l, TimeUnit tu) throws InterruptedException {
      throw new UnsupportedOperationException();
    }

    @Override
    public <T> T invokeAny(Collection<? extends Callable<T>> tasks)
        throws InterruptedException, ExecutionException {
      throw new UnsupportedOperationException();
    }

    @Override
    public <T> T invokeAny(Collection<? extends Callable<T>> clctn, long l, TimeUnit tu)
        throws InterruptedException, ExecutionException, TimeoutException {
      throw new UnsupportedOperationException();
    }
  }
}
