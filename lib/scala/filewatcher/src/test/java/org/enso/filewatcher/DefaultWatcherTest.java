package org.enso.filewatcher;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.StandardWatchEventKinds;
import java.nio.file.WatchEvent;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.enso.filewatcher.Watcher.EventType;
import org.enso.filewatcher.Watcher.WatcherEvent;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** What the watcher makes of single events. Its event loop runs only when a test starts it. */
public class DefaultWatcherTest {
  private static final long TIMEOUT_SECONDS = 10;

  @Rule public TemporaryFolder tmpFolder = new TemporaryFolder();

  private final BlockingQueue<WatcherEvent> events = new LinkedBlockingQueue<>();
  private final BlockingQueue<Watcher.WatcherError> errors = new LinkedBlockingQueue<>();
  private final BlockingQueue<Runnable> eventLoop = new LinkedBlockingQueue<>();

  private DefaultWatcher startWatcher(Path dir) throws Exception {
    var service = FileSystems.getDefault().newWatchService();
    var watcher = new DefaultWatcher(dir, events::add, errors::add, service);
    watcher.start(eventLoop::add);
    return watcher;
  }

  private void awaitEvent(WatcherEvent expected) throws InterruptedException {
    WatcherEvent event;
    do {
      event = events.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS);
      assertTrue("There is no " + expected, event != null);
    } while (!event.equals(expected));
  }

  @Test
  public void reportsChangesThatCameTogether() throws Exception {
    var dir = tmpFolder.newFolder().toPath();
    var file = dir.resolve("a.txt");
    Files.writeString(file, "Initial content");
    try (var watcher = startWatcher(dir)) {
      // The loop does not run yet, so that all changes are waiting when it does.
      for (var i = 0; i < 5; i++) {
        Files.writeString(file, "More", StandardOpenOption.APPEND);
      }
      Thread.sleep(1000);
      new Thread(eventLoop.take()).start();
      awaitEvent(new WatcherEvent(file, EventType.MODIFY));
    }
  }

  @Test
  public void reportsLostEventsAndGoesOn() throws Exception {
    var dir = tmpFolder.newFolder().toPath();
    try (var watcher = startWatcher(dir)) {
      watcher.dispatchEvent(new Overflow(), dir);
      assertEquals(new WatcherEvent(dir, EventType.OVERFLOW), events.poll());
      assertTrue("No error is reported: " + errors, errors.isEmpty());
    }
  }

  @Test
  public void watchesDirectoriesWhoseCreationWasLost() throws Exception {
    var dir = tmpFolder.newFolder().toPath();
    var lost = dir.resolve("lost");
    try (var watcher = startWatcher(dir)) {
      Files.createDirectory(lost);
      watcher.dispatchEvent(new Overflow(), dir);
      var file = lost.resolve("a.txt");
      Files.writeString(file, "New");
      new Thread(eventLoop.take()).start();
      awaitEvent(new WatcherEvent(file, EventType.CREATE));
    }
  }

  /** As the JDK makes it: it names no path. */
  private static final class Overflow implements WatchEvent<Object> {
    @Override
    public Kind<Object> kind() {
      return StandardWatchEventKinds.OVERFLOW;
    }

    @Override
    public int count() {
      return 1;
    }

    @Override
    public Object context() {
      return null;
    }
  }
}
