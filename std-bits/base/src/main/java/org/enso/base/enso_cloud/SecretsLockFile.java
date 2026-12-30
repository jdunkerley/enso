package org.enso.base.enso_cloud;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AccessDeniedException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The lock file of the secrets file, {@code <file>.lock}, shared with the app's Node store ({@code
 * lockFile.ts}), which follows the same protocol.
 *
 * <p>A writer holds the lock file, created exclusively, with a token of this acquisition in it. A
 * lock older than 30 s is stale and may be removed by a waiter. Seeing that and removing it are two
 * steps: two waiters could both see one stale lock, the first remove it and take its own, and the
 * second then remove that fresh one, leaving both to write. So only the waiter that has created
 * {@code <file>.lock.takeover} (with a token of its own) may remove a stale lock, and it looks at
 * the lock again while holding it.
 *
 * <p>Nothing is removed on the strength of an earlier look: before every attempt, a refused one
 * being tried again, the file must still hold the same token (and a lock taken over still be dead).
 * A release removes only its writer's own lock: a writer stalled for over 30 s has been taken over,
 * and the lock there is the next writer's. For the same reason a writer checks that the lock still
 * holds its token just before it replaces the secrets file, and fails if it does not. A lock of
 * this process's that could not be removed is remembered by its token, so that its next write
 * removes it (by the same takeover steps) rather than waiting for it to go stale.
 *
 * <p>A lock or takeover file whose token could not be written is left where it is: by then it may
 * be another writer's, and without a whole token there is nothing to show that it is not. It goes
 * stale like any other, so writes wait, and time out, for those 30 s.
 *
 * <p>The ten seconds cover the whole wait, the retries made within it included, and a lock that
 * comes free after them is not taken. A refusal that goes on for about a second, such as a folder
 * that may not be written to, ends the wait sooner, with that refusal.
 *
 * <p>What is left, none of it closed by a file of this kind:
 *
 * <ul>
 *   <li>A check and the removal or rename after it are two calls. A writer that stalls for over 30
 *       s between the two is not noticed; nor, in the same gap, is a lock or takeover file
 *       replaced.
 *   <li>The age of a lock comes from the wall clock. A clock set forward makes a held lock look
 *       stale; its writer then fails at the check, unless the takeover falls in the gap above.
 *   <li>A version of either store from before this protocol ignores {@code <file>.lock.takeover},
 *       and neither keeps a token nor checks before it writes, so beside one the old races remain.
 * </ul>
 */
final class SecretsLockFile {
  private static final Logger LOGGER = LoggerFactory.getLogger(SecretsLockFile.class);
  private static final long STALE_LOCK_MILLIS = 30_000;
  private static final long LOCK_RETRY_MILLIS = 50;
  private static final long LOCK_TIMEOUT_MILLIS = 10_000;
  private static final String TAKEOVER_SUFFIX = ".takeover";
  // With the delay growing by 20 ms each time, just over a second in all.
  private static final int ATTEMPTS = 11;
  // How long refusals may go on unbroken before the wait for the lock gives up with the last one.
  private static final long REFUSAL_LIMIT_NANOS = Duration.ofSeconds(1).toNanos();
  private static final boolean WINDOWS = System.getProperty("os.name", "").startsWith("Windows");

  /** The tokens of the locks this process could not remove, by lock path. */
  private static final Map<Path, String> ABANDONED = new ConcurrentHashMap<>();

  /** The lock's file operations; tests replace them to have them refused. */
  interface FileCalls {
    /**
     * Creates {@code file} with {@code content}; false when it already exists. A file whose content
     * could not be written is left: it may no longer be this writer's.
     */
    default boolean create(Path file, String content) throws IOException {
      try {
        // One call, which an interrupted thread completes: a channel of our own would be closed.
        Files.write(
            file,
            content.getBytes(StandardCharsets.UTF_8),
            StandardOpenOption.CREATE_NEW,
            StandardOpenOption.WRITE);
        return true;
      } catch (FileAlreadyExistsException e) {
        return false;
      }
    }

    default String read(Path file) throws IOException {
      return Files.readString(file, StandardCharsets.UTF_8);
    }

    default void delete(Path file) throws IOException {
      Files.deleteIfExists(file);
    }
  }

  static final FileCalls FILES = new FileCalls() {};

  /** The lock as its writer holds it. */
  interface Hold {
    /** Fails unless the lock is still this writer's: call it just before committing. */
    void check() throws IOException;
  }

  /** What runs under the lock. */
  interface IoAction {
    void run(Hold hold) throws IOException;
  }

  private interface Refusable<T> {
    T attempt() throws IOException;
  }

  private SecretsLockFile() {}

  /** Runs {@code action} holding the lock file, waiting up to 10 s for another holder. */
  static void run(Path lock, IoAction action) throws IOException {
    run(lock, FILES, action);
  }

  /** As {@link #run(Path, IoAction)}, for tests. */
  static void run(Path lock, FileCalls files, IoAction action) throws IOException {
    run(lock, Duration.ofMillis(LOCK_TIMEOUT_MILLIS), () -> {}, files, action);
  }

  /**
   * As {@link #run(Path, IoAction)}, for tests: {@code onStale} runs between seeing a stale lock
   * and acting on it.
   */
  static void run(Path lock, Duration timeout, Runnable onStale, IoAction action)
      throws IOException {
    run(lock, timeout, onStale, FILES, action);
  }

  static void run(Path lock, Duration timeout, Runnable onStale, FileCalls files, IoAction action)
      throws IOException {
    var token = newToken();
    acquire(lock, token, System.nanoTime() + timeout.toNanos(), onStale, files);
    ABANDONED.remove(lock);
    try {
      action.run(
          () -> {
            if (!token.equals(retryRefused(noDeadline(), () -> contentOf(files, lock)))) {
              throw new IOException(
                  "Could not lock " + lock + ": another writer took it over. Nothing was saved.");
            }
          });
    } finally {
      release(lock, token, files);
    }
  }

  /** Creates the lock file with {@code token}, waiting until {@code deadline}. */
  private static void acquire(
      Path lock, String token, long deadline, Runnable onStale, FileCalls files)
      throws IOException {
    var refused = false;
    var refusedSince = 0L;
    while (true) {
      var atOnce = false;
      try {
        if (files.create(lock, token)) {
          if (System.nanoTime() - deadline <= 0) {
            return;
          }
          release(lock, token, files);
          throw timedOut(lock);
        }
        atOnce = removeDeadLock(lock, deadline, onStale, files);
        refused = false;
      } catch (FileSystemException e) {
        // Windows refuses a file whose deletion, by another writer's release, is still pending.
        if (!isRefusal(e)) {
          throw e;
        }
        var now = System.nanoTime();
        if (!refused) {
          refused = true;
          refusedSince = now;
        }
        if (now - refusedSince >= REFUSAL_LIMIT_NANOS || now - deadline > 0) {
          throw e;
        }
      }
      if (System.nanoTime() - deadline > 0) {
        throw timedOut(lock);
      }
      if (!atOnce) {
        try {
          Thread.sleep(LOCK_RETRY_MILLIS);
        } catch (InterruptedException ie) {
          Thread.currentThread().interrupt();
          throw new IOException("Interrupted waiting for " + lock, ie);
        }
      }
    }
  }

  private static IOException timedOut(Path lock) {
    return new IOException("Timed out waiting for " + lock);
  }

  /** A token for one acquisition of a lock or takeover file. */
  private static String newToken() {
    return ProcessHandle.current().pid() + " " + UUID.randomUUID();
  }

  /**
   * Whether the file was refused as another program's hold on it refuses it: access denied (also
   * what Windows answers while a deletion is pending) or, on Windows, a sharing violation, which
   * arrives as a plain FileSystemException. A read-only file system is neither.
   */
  private static boolean isRefusal(FileSystemException e) {
    if (e instanceof AccessDeniedException) {
      return true;
    }
    return WINDOWS && e.getClass() == FileSystemException.class && !isReadOnly(e.getFile());
  }

  private static boolean isReadOnly(String file) {
    try {
      return Files.getFileStore(Path.of(file).toAbsolutePath().getParent()).isReadOnly();
    } catch (IOException | RuntimeException e) {
      return false;
    }
  }

  private static long noDeadline() {
    return System.nanoTime() + Long.MAX_VALUE / 2;
  }

  /** Runs {@code attempt}, and again while it is refused, but not past {@code deadline}. */
  private static <T> T retryRefused(long deadline, Refusable<T> attempt) throws IOException {
    for (var count = 1; ; count++) {
      try {
        return attempt.attempt();
      } catch (FileSystemException e) {
        var pause = 20L * count;
        var past = System.nanoTime() + Duration.ofMillis(pause).toNanos() - deadline > 0;
        if (!isRefusal(e) || count >= ATTEMPTS || past) {
          throw e;
        }
        try {
          Thread.sleep(pause);
        } catch (InterruptedException ie) {
          Thread.currentThread().interrupt();
          throw e;
        }
      }
    }
  }

  /** What {@code file} holds, or null when there is none. */
  private static String contentOf(FileCalls files, Path file) throws IOException {
    try {
      return files.read(file);
    } catch (NoSuchFileException gone) {
      return null;
    }
  }

  /** Removes {@code file} if {@code isStill} says it may be, asking again before every attempt. */
  private static void removeIf(
      FileCalls files, Path file, long deadline, Refusable<Boolean> isStill) throws IOException {
    retryRefused(
        deadline,
        () -> {
          if (isStill.attempt()) {
            files.delete(file);
          }
          return null;
        });
  }

  /** How long ago {@code file} was written, in milliseconds, or -1 when there is none. */
  private static long ageOf(Path file, long deadline) throws IOException {
    try {
      var written = retryRefused(deadline, () -> Files.getLastModifiedTime(file));
      return Math.max(Instant.now().toEpochMilli() - written.toMillis(), 0);
    } catch (NoSuchFileException gone) {
      return -1;
    }
  }

  /** Whether the lock, {@code age} milliseconds old, is one that nobody holds. */
  private static boolean isDeadLock(FileCalls files, Path lock, long age) throws IOException {
    if (age > STALE_LOCK_MILLIS) {
      return true;
    }
    var token = ABANDONED.get(lock);
    return token != null && token.equals(contentOf(files, lock));
  }

  /** Removes a takeover file a crash left behind, if it is still the one and still old. */
  private static void removeCrashedTakeover(FileCalls files, Path takeover, long deadline)
      throws IOException {
    var seen = retryRefused(deadline, () -> contentOf(files, takeover));
    removeIf(
        files,
        takeover,
        deadline,
        () ->
            ageOf(takeover, deadline) > STALE_LOCK_MILLIS
                && Objects.equals(contentOf(files, takeover), seen));
  }

  /** Removes the lock if nobody holds it. Returns whether to try to take it again at once. */
  private static boolean removeDeadLock(Path lock, long deadline, Runnable onStale, FileCalls files)
      throws IOException {
    var age = ageOf(lock, deadline);
    if (age < 0) {
      return true;
    }
    if (!retryRefused(deadline, () -> isDeadLock(files, lock, age))) {
      return false;
    }
    onStale.run();
    var takeover = lock.resolveSibling(lock.getFileName() + TAKEOVER_SUFFIX);
    var token = newToken();
    if (!files.create(takeover, token)) {
      // Another waiter is at it, or one that crashed left the file behind.
      removeCrashedTakeover(files, takeover, deadline);
      return false;
    }
    try {
      // Looked at again: the lock seen may have been taken over already, and this one be new.
      var seen = retryRefused(deadline, () -> contentOf(files, lock));
      removeIf(
          files,
          lock,
          deadline,
          () -> {
            var current = ageOf(lock, deadline);
            return current >= 0
                && isDeadLock(files, lock, current)
                && Objects.equals(contentOf(files, lock), seen);
          });
    } finally {
      try {
        removeIf(files, takeover, deadline, () -> token.equals(contentOf(files, takeover)));
      } catch (IOException e) {
        LOGGER.warn("Could not remove {}: {}", takeover, e.toString());
      }
    }
    return true;
  }

  /** Removes the lock if it still holds {@code token}. */
  private static void release(Path lock, String token, FileCalls files) {
    try {
      removeIf(files, lock, noDeadline(), () -> token.equals(contentOf(files, lock)));
    } catch (IOException e) {
      // Not thrown: the write has happened, and the next one of this process removes the lock.
      ABANDONED.put(lock, token);
      LOGGER.warn("Could not remove {}: {}", lock, e.toString());
    }
  }
}
