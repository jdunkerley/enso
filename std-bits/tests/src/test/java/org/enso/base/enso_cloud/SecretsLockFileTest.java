package org.enso.base.enso_cloud;

import static org.junit.Assert.*;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.*;
import java.nio.file.attribute.FileTime;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.*;
import org.junit.rules.TemporaryFolder;

public class SecretsLockFileTest {
  @Rule public TemporaryFolder tmp = new TemporaryFolder();

  private Path lock() {
    return tmp.getRoot().toPath().resolve("secrets.json.lock");
  }

  private static void leftLongAgo(Path file) throws IOException {
    Files.writeString(file, "");
    Files.setLastModifiedTime(file, FileTime.from(Instant.now().minusSeconds(60)));
  }

  /*
   * The interleaving: B sees the stale lock; A sees it too, removes it and takes its own lock; only
   * then does B act on what it saw. B must not remove A's lock.
   */
  @Test
  public void aWaiterActingLateDoesNotRemoveTheLockJustTaken() throws Exception {
    var lock = lock();
    leftLongAgo(lock);
    var bSawTheStaleLock = new CountDownLatch(1);
    var aHasTheLock = new CountDownLatch(1);
    var aHolds = new AtomicBoolean();
    var overlapped = new AtomicBoolean();
    var b =
        CompletableFuture.runAsync(
            () -> {
              try {
                SecretsLockFile.run(
                    lock,
                    Duration.ofSeconds(10),
                    () -> {
                      bSawTheStaleLock.countDown();
                      await(aHasTheLock);
                    },
                    () -> overlapped.set(aHolds.get()));
              } catch (IOException e) {
                throw new UncheckedIOException(e);
              }
            });
    await(bSawTheStaleLock);
    SecretsLockFile.run(
        lock,
        () -> {
          aHolds.set(true);
          aHasTheLock.countDown();
          // Long enough for B to have entered, had it got the lock while A holds it.
          sleep(500);
          aHolds.set(false);
        });
    b.get(10, TimeUnit.SECONDS);
    assertFalse(overlapped.get());
    assertFalse(Files.exists(lock));
  }

  @Test
  public void aTakeoverFileLeftByACrashDoesNotKeepAStaleLockInPlace() throws Exception {
    var lock = lock();
    var takeover = lock.resolveSibling("secrets.json.lock.takeover");
    leftLongAgo(lock);
    leftLongAgo(takeover);
    var ran = new AtomicBoolean();
    SecretsLockFile.run(lock, () -> ran.set(true));
    assertTrue(ran.get());
    assertFalse(Files.exists(lock));
    assertFalse(Files.exists(takeover));
  }

  @Test
  public void aWriterWhoseLockWasTakenOverLeavesTheNextWritersLock() throws Exception {
    var lock = lock();
    // As after a stall of over 30 s: by the release, the lock holds another writer's token.
    SecretsLockFile.run(lock, () -> Files.writeString(lock, "the next writer"));
    assertEquals("the next writer", Files.readString(lock));
  }

  @Test
  public void waitingForALockSomeoneElseHoldsTimesOut() throws Exception {
    var lock = lock();
    Files.writeString(lock, "someone else");
    var ran = new AtomicBoolean();
    var error =
        assertThrows(
            IOException.class,
            () -> SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, () -> ran.set(true)));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Timed out waiting for "));
    assertFalse(ran.get());
    assertEquals("someone else", Files.readString(lock));
  }

  /** A directory that refuses changes stands for a lock another program holds. */
  @Test
  public void aLockThatCouldNotBeRemovedIsTakenOverByTheNextWrite() throws Exception {
    var directory = tmp.newFolder("held").toPath();
    var lock = directory.resolve("secrets.json.lock");
    Assume.assumeTrue(Files.getFileStore(directory).supportsFileAttributeView("posix"));
    var writable = Files.getPosixFilePermissions(directory);
    try {
      SecretsLockFile.run(
          lock,
          () ->
              Files.setPosixFilePermissions(
                  directory, PosixFilePermissions.fromString("r-x------")));
      // Root ignores the permissions, and then there is nothing to see.
      Assume.assumeTrue(Files.exists(lock));
    } finally {
      Files.setPosixFilePermissions(directory, writable);
    }
    var ran = new AtomicBoolean();
    // Far less than the 30 s the lock takes to go stale.
    SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, () -> ran.set(true));
    assertTrue(ran.get());
    assertFalse(Files.exists(lock));
  }

  private static void await(CountDownLatch latch) {
    try {
      assertTrue(latch.await(10, TimeUnit.SECONDS));
    } catch (InterruptedException e) {
      throw new AssertionError(e);
    }
  }

  private static void sleep(long millis) {
    try {
      Thread.sleep(millis);
    } catch (InterruptedException e) {
      throw new AssertionError(e);
    }
  }
}
