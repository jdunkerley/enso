package org.enso.downloader.http;

import static org.hamcrest.CoreMatchers.containsString;
import static org.hamcrest.CoreMatchers.instanceOf;
import static org.hamcrest.CoreMatchers.is;
import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.greaterThan;
import static org.hamcrest.Matchers.lessThan;
import static org.hamcrest.Matchers.lessThanOrEqualTo;
import static org.hamcrest.Matchers.notNullValue;
import static org.junit.Assert.assertTrue;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Random;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.enso.cli.task.ProgressListener;
import org.enso.cli.task.TaskProgress;
import org.enso.shttp.HTTPTestHelperServer;
import org.enso.shttp.HybridHTTPServer;
import org.enso.shttp.SimpleHttpHandler;
import org.enso.testkit.RetryTestRule;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Rule;
import org.junit.Test;
import scala.Option;
import scala.util.Try;

public class HttpDownloaderTest {

  private static final int port = 8090;
  private static final String TEXTS_FOO_URI = "http://localhost:" + port + "/texts/foo";
  public static final String REDIRECT_URI = "/redirect";
  private static HybridHTTPServer server;
  private static ExecutorService serverExecutor;

  /**
   * The server answers only once this is open, so that a test can add its listener to a download
   * before any of it arrives.
   */
  private static volatile CountDownLatch responseGate = new CountDownLatch(0);

  @Rule public RetryTestRule retry = new RetryTestRule(3);

  @BeforeClass
  public static void initServer() throws URISyntaxException, IOException {
    serverExecutor = Executors.newSingleThreadExecutor();
    server = HTTPTestHelperServer.createServer("localhost", port, serverExecutor, false, null);
    server.addHandler("/texts", new TextHandler());
    server.addHandler("/redirect", new RedirectHandler());
    server.addHandler("/files", new BigFileHandler());
    server.start();
  }

  @AfterClass
  public static void stopServer() {
    server.stop();
    serverExecutor.shutdown();
  }

  @Test
  public void fetchStringTest() throws URISyntaxException {
    var uri = new URI(TEXTS_FOO_URI);
    var task = HTTPDownload.fetchString(uri);
    var resp = task.force();
    assertThat(resp.content(), containsString("Hello"));
  }

  @Test
  public void handleRedirectTest() throws URISyntaxException {
    var uriStr = "http://localhost:" + port + REDIRECT_URI;
    var uri = new URI(uriStr);
    var task = HTTPDownload.fetchString(uri);
    var resp = task.force();
    assertThat(resp.content(), containsString("Hello"));
  }

  @Test
  public void downloadSmallFileTest() throws Exception {
    var uriStr = "http://localhost:" + port + "/get";
    var uri = new URI(uriStr);
    Path dest = Files.createTempFile("enso-downloader-test", ".json");
    try {
      var task = HTTPDownload.download(uri, dest);
      var resp = task.force();
      assertThat(resp.toFile().exists(), is(true));
      assertThat(resp.toFile(), is(dest.toFile()));
    } finally {
      Files.deleteIfExists(dest);
    }
  }

  @Test
  public void handleResourceNotFound() throws Exception {
    var uri = new URI("http://localhost:" + port + "/not-found-FOO-BAR");
    var task = HTTPDownload.fetchString(uri);
    var resp = TaskProgress.waitForTask(task);
    assertThat(resp.isFailure(), is(true));
    var exception = resp.failed().get();
    assertThat(exception, instanceOf(ResourceNotFound.class));
  }

  @Test
  public void downloadBigFileWithProgress() throws Exception {
    var uriStr = "http://localhost:" + port + "/files/big.txt";
    var uri = new URI(uriStr);
    Path dest = Files.createTempFile("enso-downloader-test", ".txt");
    var listener = new RecordingListener<Path>();
    responseGate = new CountDownLatch(1);
    var task = HTTPDownload.download(uri, dest);
    task.addProgressListener(listener);
    responseGate.countDown();
    var resp = task.force();
    assertThat(resp.toFile().exists(), is(true));

    var result = listener.awaitResult();
    assertTrue(result.isSuccess());
    assertThat(result.get(), is(dest));

    var progressCalls = listener.progress;
    assertThat("Progress reported was called at least twice", progressCalls.size(), greaterThan(1));
    for (var update : progressCalls) {
      assertThat(update.total().isDefined(), is(true));
      assertThat(update.total().get(), is(BigFileHandler.BIG_FILE_SIZE));
      assertThat(
          "Reported progress should not exceed total size",
          update.done(),
          lessThanOrEqualTo(BigFileHandler.BIG_FILE_SIZE));
    }
    for (int i = 0; i < progressCalls.size() - 1; i++) {
      var progress = progressCalls.get(i).done();
      var nextProgress = progressCalls.get(i + 1).done();
      assertThat("Progress should be increasing", progress, lessThan(nextProgress));
    }
    BigFileHandler.assertSameFileContent(dest);
    Files.deleteIfExists(dest);
  }

  @Test
  public void fetchStringWithProgress() throws Exception {
    var uri = new URI(TEXTS_FOO_URI);
    var listener = new RecordingListener<APIResponse>();
    responseGate = new CountDownLatch(1);
    var task = HTTPDownload.fetchString(uri);
    task.addProgressListener(listener);
    responseGate.countDown();
    var resp = task.force();
    assertThat(resp.content(), containsString("Hello"));

    var result = listener.awaitResult();
    assertTrue(result.isSuccess());
    assertThat(result.get(), notNullValue());
    assertThat(result.get().content(), containsString("Hello"));

    assertThat(
        "Progress reported was called at least once", listener.progress.size(), greaterThan(0));
    for (var update : listener.progress) {
      assertThat(update.total().isDefined(), is(true));
      assertThat(update.total().get(), instanceOf(Long.class));
      assertThat((Long) update.total().get(), greaterThan(0L));
    }
  }

  private record Progress(long done, Option<Object> total) {}

  /**
   * Remembers what it is told, for the test to check on its own thread: an assertion that fails on
   * the download's thread fails no test. Nor does `force` wait for the other listeners of its task,
   * so the test has to wait for `done` itself.
   */
  private static final class RecordingListener<T> implements ProgressListener<T> {
    final List<Progress> progress = new CopyOnWriteArrayList<>();
    private final List<Try<T>> results = new CopyOnWriteArrayList<>();
    private final CountDownLatch finished = new CountDownLatch(1);

    @Override
    public void progressUpdate(long done, Option<Object> total) {
      progress.add(new Progress(done, total));
    }

    @Override
    public void done(Try<T> result) {
      results.add(result);
      finished.countDown();
    }

    /** The result `done` was called with, which it has to be exactly once. */
    Try<T> awaitResult() throws InterruptedException {
      assertTrue("Done was not called", finished.await(30, TimeUnit.SECONDS));
      assertThat("Done was called exactly once", results.size(), is(1));
      return results.get(0);
    }
  }

  private static void awaitResponseGate() throws IOException {
    try {
      if (!responseGate.await(30, TimeUnit.SECONDS)) {
        throw new IOException("The test never let the server answer.");
      }
    } catch (InterruptedException e) {
      throw new IOException(e);
    }
  }

  private static class TextHandler extends SimpleHttpHandler {
    @Override
    protected void doHandle(HttpExchange exchange) throws IOException {
      awaitResponseGate();
      if (exchange.getRequestURI().toString().equals("/texts/foo")) {
        sendResponse(200, "Hello, world!", exchange);
      } else {
        exchange.sendResponseHeaders(404, -1);
      }
    }
  }

  private static class RedirectHandler extends SimpleHttpHandler {
    @Override
    protected void doHandle(HttpExchange exchange) throws IOException {
      if (exchange.getRequestURI().toString().equals(REDIRECT_URI)) {
        exchange.getResponseHeaders().add("Location", TEXTS_FOO_URI);
        exchange.sendResponseHeaders(302, -1);
      } else {
        exchange.sendResponseHeaders(404, -1);
      }
    }
  }

  private static class BigFileHandler extends SimpleHttpHandler {
    private static final int CHUNK_SIZE = 4096;
    private static final long BIG_FILE_SIZE = 10 * CHUNK_SIZE;
    private static final byte[] BIG_FILE_CONTENT;

    static {
      var rnd = new Random(42);
      var sb = new StringBuilder();
      for (int i = 0; i < BIG_FILE_SIZE; i++) {
        char c = (char) (rnd.nextInt(26) + 'a');
        sb.append(c);
      }
      BIG_FILE_CONTENT = sb.toString().getBytes(StandardCharsets.UTF_8);
    }

    @Override
    protected void doHandle(HttpExchange exchange) throws IOException {
      awaitResponseGate();
      if (exchange.getRequestURI().toString().equals("/files/big.txt")) {
        long chunks = BIG_FILE_SIZE / CHUNK_SIZE;
        exchange.getResponseHeaders().set("Content-Length", Long.toString(BIG_FILE_SIZE));
        exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
        exchange.getResponseHeaders().set("Transfer-Encoding", "chunked");
        exchange.sendResponseHeaders(200, BIG_FILE_SIZE);
        try (var os = exchange.getResponseBody()) {
          for (int i = 0; i < chunks; i++) {
            os.write(BIG_FILE_CONTENT, i * CHUNK_SIZE, CHUNK_SIZE);
          }
        }
      } else {
        exchange.sendResponseHeaders(404, -1);
      }
    }

    static void assertSameFileContent(Path file) throws IOException {
      byte[] readbytes = Files.readAllBytes(file);
      assertThat(readbytes, is(BIG_FILE_CONTENT));
    }
  }
}
