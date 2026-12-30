package org.enso.base.enso_cloud;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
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
 * {@code <file>.lock.takeover} may remove a stale lock, and it looks at the lock again while
 * holding it.
 *
 * <p>A takeover file left by a crash is removed once it is 30 s old. That check and removal are not
 * one step either, but getting it wrong needs a crash inside the few file operations the takeover
 * file covers, and then two waiters arriving together.
 *
 * <p>A release removes the lock only while it holds its own token: a writer stalled for over 30 s
 * has been taken over, and the lock there is the next writer's.
 */
final class SecretsLockFile {
  private static final Logger LOGGER = LoggerFactory.getLogger(SecretsLockFile.class);
  private static final long STALE_LOCK_MILLIS = 30_000;
  private static final long LOCK_RETRY_MILLIS = 50;
  private static final long LOCK_TIMEOUT_MILLIS = 10_000;
  private static final String TAKEOVER_SUFFIX = ".takeover";

  /** What runs under the lock. */
  interface IoAction {
    void run() throws IOException;
  }

  private SecretsLockFile() {}

  /** Runs {@code action} holding the lock file, waiting up to 10 s for another holder. */
  static void run(Path lock, IoAction action) throws IOException {
    run(lock, Duration.ofMillis(LOCK_TIMEOUT_MILLIS), () -> {}, action);
  }

  /**
   * As {@link #run(Path, IoAction)}, for tests: {@code onStale} runs between seeing a stale lock
   * and acting on it.
   */
  static void run(Path lock, Duration timeout, Runnable onStale, IoAction action)
      throws IOException {
    var token = ProcessHandle.current().pid() + " " + UUID.randomUUID();
    var deadline = System.nanoTime() + timeout.toNanos();
    while (!createExclusively(lock, token)) {
      if (removeStaleLock(lock, onStale)) {
        continue;
      }
      if (System.nanoTime() > deadline) {
        throw new IOException("Timed out waiting for " + lock);
      }
      try {
        Thread.sleep(LOCK_RETRY_MILLIS);
      } catch (InterruptedException ie) {
        Thread.currentThread().interrupt();
        throw new IOException("Interrupted waiting for " + lock, ie);
      }
    }
    try {
      action.run();
    } finally {
      release(lock, token);
    }
  }

  /** Creates {@code file} exclusively with {@code content}; false when it already exists. */
  private static boolean createExclusively(Path file, String content) throws IOException {
    try {
      Files.createFile(file);
    } catch (FileAlreadyExistsException e) {
      return false;
    }
    try {
      Files.writeString(
          file, content, StandardCharsets.UTF_8, StandardOpenOption.TRUNCATE_EXISTING);
    } catch (IOException e) {
      removeQuietly(file);
      throw e;
    }
    return true;
  }

  /** How long ago {@code file} was written, in milliseconds, or -1 when there is none. */
  private static long ageOf(Path file) throws IOException {
    try {
      var age = Instant.now().toEpochMilli() - Files.getLastModifiedTime(file).toMillis();
      return Math.max(age, 0);
    } catch (NoSuchFileException gone) {
      return -1;
    }
  }

  /** Removes the lock if it is stale. Returns whether to try to take it again at once. */
  private static boolean removeStaleLock(Path lock, Runnable onStale) throws IOException {
    var age = ageOf(lock);
    if (age < 0) {
      return true;
    }
    if (age <= STALE_LOCK_MILLIS) {
      return false;
    }
    onStale.run();
    var takeover = lock.resolveSibling(lock.getFileName() + TAKEOVER_SUFFIX);
    if (!createExclusively(takeover, "")) {
      // Another waiter is at it, or one that crashed left the file behind.
      if (ageOf(takeover) > STALE_LOCK_MILLIS) {
        removeQuietly(takeover);
      }
      return false;
    }
    try {
      // Looked at again: the lock seen may have been taken over already, and this one be new.
      if (ageOf(lock) > STALE_LOCK_MILLIS) {
        Files.deleteIfExists(lock);
      }
    } finally {
      removeQuietly(takeover);
    }
    return true;
  }

  /** Removes the lock if it still holds {@code token}. */
  private static void release(Path lock, String token) {
    try {
      if (!Files.readString(lock, StandardCharsets.UTF_8).equals(token)) {
        return;
      }
    } catch (NoSuchFileException gone) {
      return;
    } catch (IOException e) {
      LOGGER.warn("Could not read {}: {}", lock, e.toString());
      return;
    }
    removeQuietly(lock);
  }

  /** Removes a file, logging rather than throwing: a completed write must not report a failure. */
  private static void removeQuietly(Path file) {
    try {
      Files.deleteIfExists(file);
    } catch (IOException e) {
      LOGGER.warn("Could not remove {}: {}", file, e.toString());
    }
  }
}
