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
                    hold -> overlapped.set(aHolds.get()));
              } catch (IOException e) {
                throw new UncheckedIOException(e);
              }
            });
    await(bSawTheStaleLock);
    SecretsLockFile.run(
        lock,
        hold -> {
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
    SecretsLockFile.run(lock, hold -> ran.set(true));
    assertTrue(ran.get());
    assertFalse(Files.exists(lock));
    assertFalse(Files.exists(takeover));
  }

  @Test
  public void aWriterWhoseLockWasTakenOverLeavesTheNextWritersLock() throws Exception {
    var lock = lock();
    // As after a stall of over 30 s: by the release, the lock holds another writer's token.
    SecretsLockFile.run(lock, hold -> Files.writeString(lock, "the next writer"));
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
            () ->
                SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, hold -> ran.set(true)));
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
          hold ->
              Files.setPosixFilePermissions(
                  directory, PosixFilePermissions.fromString("r-x------")));
      // Root ignores the permissions, and then there is nothing to see.
      Assume.assumeTrue(Files.exists(lock));
    } finally {
      Files.setPosixFilePermissions(directory, writable);
    }
    var ran = new AtomicBoolean();
    // Far less than the 30 s the lock takes to go stale.
    SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, hold -> ran.set(true));
    assertTrue(ran.get());
    assertFalse(Files.exists(lock));
  }

  /* A dangling link is there to create and gone to look at, every time. */
  @Test(timeout = 20_000)
  public void aLockThatLooksGoneOnEveryLookStillTimesOut() throws Exception {
    var lock = lock();
    try {
      Files.createSymbolicLink(lock, tmp.getRoot().toPath().resolve("nowhere"));
    } catch (IOException | UnsupportedOperationException e) {
      Assume.assumeNoException("Links cannot be made here", e);
    }
    var error =
        assertThrows(
            IOException.class,
            () -> SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, hold -> {}));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Timed out waiting for "));
  }

  /* Between two attempts of a refused removal, time passes: the file may be somebody else's. */
  @Test
  public void aReleaseRefusedOnceLeavesTheLockAnotherWriterHasTakenSince() throws Exception {
    var lock = lock();
    var files = new Refusing();
    files.deleteRefusals(lock, 1, () -> Files.writeString(lock, "the next writer"));
    run(lock, files, hold -> {});
    assertEquals("the next writer", Files.readString(lock));
  }

  @Test
  public void aTakeoverRefusedOnceLeavesTheLockAnotherWriterHasTakenSince() throws Exception {
    var lock = lock();
    leftLongAgo(lock);
    var released = new CompletableFuture<String>();
    var files = new Refusing();
    files.deleteRefusals(
        lock,
        1,
        () -> {
          Files.writeString(lock, "the next writer");
          // It lets go a little later; until then nobody else may remove its lock.
          CompletableFuture.runAsync(
              () -> {
                sleep(300);
                try {
                  released.complete(Files.exists(lock) ? Files.readString(lock) : "removed");
                  Files.deleteIfExists(lock);
                } catch (IOException e) {
                  released.completeExceptionally(e);
                }
              });
        });
    run(lock, files, hold -> {});
    assertEquals("the next writer", released.get(10, TimeUnit.SECONDS));
  }

  @Test
  public void aTakeoverFileRefusedOnceIsLeftIfItIsAnothers() throws Exception {
    var lock = lock();
    var takeover = lock.resolveSibling("secrets.json.lock.takeover");
    leftLongAgo(lock);
    var files = new Refusing();
    files.deleteRefusals(takeover, 1, () -> Files.writeString(takeover, "another waiter"));
    run(lock, files, hold -> {});
    assertEquals("another waiter", Files.readString(takeover));
  }

  @Test
  public void aRemovalRefusedForAMomentLeavesNoLockBehind() throws Exception {
    var lock = lock();
    var files = new Refusing();
    files.deleteRefusals(lock, 3, () -> {});
    run(lock, files, hold -> {});
    assertFalse(Files.exists(lock));
  }

  @Test
  public void aReadRefusedForAMomentLeavesNoLockBehind() throws Exception {
    var lock = lock();
    var files = new Refusing();
    // Armed by the action, so that it is the release that is refused.
    run(lock, files, hold -> files.readRefusals(lock, 3));
    assertFalse(Files.exists(lock));
  }

  @Test
  public void aCreateRefusedForAMomentIsWaitedOut() throws Exception {
    for (var name : new String[] {"secrets.json.lock", "secrets.json.lock.takeover"}) {
      var lock = lock();
      leftLongAgo(lock);
      var files = new Refusing();
      files.createRefusals(lock.resolveSibling(name), 2);
      var ran = new AtomicBoolean();
      run(lock, files, hold -> ran.set(true));
      assertTrue(name, ran.get());
      assertFalse(name, Files.exists(lock));
    }
  }

  @Test
  public void aCreateRefusedForGoodFailsWithThatReason() throws Exception {
    var lock = lock();
    var files = new Refusing();
    files.createRefusals(lock, Integer.MAX_VALUE);
    assertThrows(
        AccessDeniedException.class,
        () -> SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, files, hold -> {}));
  }

  /*
   * The interleaving: A creates the file and stalls while writing its token; B takes it over; A's
   * write then fails. Without a whole token there is no saying whose the file is.
   */
  @Test
  public void aTokenThatCouldNotBeWrittenLeavesTheFile() throws Exception {
    for (var name : new String[] {"secrets.json.lock", "secrets.json.lock.takeover"}) {
      var lock = lock();
      var target = lock.resolveSibling(name);
      if (!target.equals(lock)) {
        leftLongAgo(lock);
      }
      var files =
          new SecretsLockFile.FileCalls() {
            @Override
            public boolean create(Path file, String content) throws IOException {
              if (!file.equals(target)) {
                return SecretsLockFile.FileCalls.super.create(file, content);
              }
              Files.writeString(file, "the next writer");
              throw new IOException("No space left on device");
            }
          };
      assertThrows(
          IOException.class,
          () -> SecretsLockFile.run(lock, Duration.ofSeconds(10), () -> {}, files, hold -> {}));
      assertEquals(name, "the next writer", Files.readString(target));
      Files.delete(target);
      Files.deleteIfExists(lock);
    }
  }

  @Test
  public void aRefusalThatGoesOnFailsSoonWithWhy() throws Exception {
    for (var name : new String[] {"secrets.json.lock", "secrets.json.lock.takeover"}) {
      var lock = lock();
      var target = lock.resolveSibling(name);
      if (!target.equals(lock)) {
        leftLongAgo(lock);
      }
      var files = new Refusing();
      files.createRefusals(target, Integer.MAX_VALUE);
      var started = System.nanoTime();
      var error =
          assertThrows(
              AccessDeniedException.class,
              () -> SecretsLockFile.run(lock, Duration.ofSeconds(10), () -> {}, files, hold -> {}));
      assertEquals(target.toString(), error.getFile());
      assertTrue(name, System.nanoTime() - started < TimeUnit.SECONDS.toNanos(4));
      // Not in a spin: about one every 50 ms.
      assertTrue(name, Integer.MAX_VALUE - files.creates < 30);
      Files.deleteIfExists(lock);
    }
  }

  /* The interleaving: the lock is freed only after the wait is over. */
  @Test
  public void aLockThatComesFreeAfterTheWaitIsNotTaken() throws Exception {
    var lock = lock();
    var files =
        new SecretsLockFile.FileCalls() {
          @Override
          public boolean create(Path file, String content) throws IOException {
            sleep(400);
            return SecretsLockFile.FileCalls.super.create(file, content);
          }
        };
    var ran = new AtomicBoolean();
    var error =
        assertThrows(
            IOException.class,
            () ->
                SecretsLockFile.run(
                    lock, Duration.ofMillis(200), () -> {}, files, hold -> ran.set(true)));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Timed out waiting for "));
    assertFalse(ran.get());
    assertFalse(Files.exists(lock));
  }

  @Test
  public void theRetriesMadeWithinTheWaitEndWithIt() throws Exception {
    var lock = lock();
    leftLongAgo(lock);
    var files = new Refusing();
    files.deleteRefusals(lock, Integer.MAX_VALUE, () -> {});
    assertThrows(
        AccessDeniedException.class,
        () -> SecretsLockFile.run(lock, Duration.ofMillis(200), () -> {}, files, hold -> {}));
    // Without the bound, one round of retries alone is eleven attempts, over a second.
    var attempts = Integer.MAX_VALUE - files.deletes;
    assertTrue("attempts: " + attempts, attempts < 11);
  }

  /* What no hold on the file causes, such as a read-only file system, is not tried again. */
  @Test
  public void anotherFailureToCreateIsNotRetried() throws Exception {
    // On Windows a plain FileSystemException is how a sharing violation arrives.
    Assume.assumeFalse(System.getProperty("os.name").startsWith("Windows"));
    var lock = lock();
    var attempts = new int[1];
    var files =
        new SecretsLockFile.FileCalls() {
          @Override
          public boolean create(Path file, String content) throws IOException {
            attempts[0]++;
            throw new FileSystemException(file.toString(), null, "Read-only file system");
          }
        };
    assertThrows(
        FileSystemException.class,
        () -> SecretsLockFile.run(lock, Duration.ofSeconds(10), () -> {}, files, hold -> {}));
    assertEquals(1, attempts[0]);
  }

  @Test
  public void theCheckFailsOnceTheLockIsAnothers() throws Exception {
    var lock = lock();
    var error =
        assertThrows(
            IOException.class,
            () ->
                SecretsLockFile.run(
                    lock,
                    hold -> {
                      hold.check();
                      Files.writeString(lock, "the next writer");
                      hold.check();
                    }));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Could not lock "));
  }

  private static void run(Path lock, Refusing files, SecretsLockFile.IoAction action)
      throws IOException {
    SecretsLockFile.run(lock, Duration.ofSeconds(10), () -> {}, files, action);
  }

  private interface Meanwhile {
    void run() throws IOException;
  }

  /** File calls that refuse a number of times, as under a sharing violation. */
  private static final class Refusing implements SecretsLockFile.FileCalls {
    private Path refusedDelete;
    private int deletes;
    private Meanwhile meanwhile;
    private Path refusedRead;
    private int reads;
    private Path refusedCreate;
    private int creates;

    void createRefusals(Path file, int times) {
      refusedCreate = file;
      creates = times;
    }

    @Override
    public boolean create(Path file, String content) throws IOException {
      if (file.equals(refusedCreate) && creates > 0) {
        creates--;
        throw new AccessDeniedException(file.toString());
      }
      return SecretsLockFile.FileCalls.super.create(file, content);
    }

    void deleteRefusals(Path file, int times, Meanwhile atEach) {
      refusedDelete = file;
      deletes = times;
      meanwhile = atEach;
    }

    void readRefusals(Path file, int times) {
      refusedRead = file;
      reads = times;
    }

    @Override
    public String read(Path file) throws IOException {
      if (file.equals(refusedRead) && reads > 0) {
        reads--;
        throw new AccessDeniedException(file.toString());
      }
      return SecretsLockFile.FileCalls.super.read(file);
    }

    @Override
    public void delete(Path file) throws IOException {
      if (file.equals(refusedDelete) && deletes > 0) {
        deletes--;
        meanwhile.run();
        throw new AccessDeniedException(file.toString());
      }
      SecretsLockFile.FileCalls.super.delete(file);
    }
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
