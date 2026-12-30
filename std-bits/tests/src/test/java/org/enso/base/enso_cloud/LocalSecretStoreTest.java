package org.enso.base.enso_cloud;

import static org.junit.Assert.*;

import java.nio.file.*;
import java.time.*;
import java.util.List;
import org.junit.*;
import org.junit.rules.TemporaryFolder;

public class LocalSecretStoreTest {
  static final String FIXTURE_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
  // The forked test JVM runs in std-bits/tests.
  static final Path FIXTURES = Path.of("..", "..", "test", "fixtures", "local-secrets");
  @Rule public TemporaryFolder tmp = new TemporaryFolder();
  final Clock clock = Clock.fixed(Instant.parse("2026-10-18T14:02:11Z"), ZoneOffset.UTC);

  private LocalSecretStore store(Path file, String key) {
    return new LocalSecretStore(file, key == null ? null : LocalSecretStore.decodeKey(key), clock);
  }

  @Test
  public void readsTheNodeWrittenFixture() throws Exception {
    var s = store(FIXTURES.resolve("node-written.json"), FIXTURE_KEY);
    assertEquals(List.of("alpha", "unicode-é"), s.list());
    assertEquals("first value", s.read("alpha"));
    assertEquals("ünïcödé ✓", s.read("unicode-é"));
  }

  @Test
  public void readsTheJavaWrittenFixture() throws Exception {
    var s = store(FIXTURES.resolve("java-written.json"), FIXTURE_KEY);
    assertEquals(List.of("alpha", "unicode-é"), s.list());
    assertEquals("first value", s.read("alpha"));
    assertEquals("ünïcödé ✓", s.read("unicode-é"));
  }

  @Test
  public void roundTripsCreateUpdateDelete() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var s = store(file, FIXTURE_KEY);
    s.create("db-password", "s3cret");
    assertEquals("s3cret", s.read("db-password"));
    s.update("db-password", "n3w");
    assertEquals("n3w", s.read("db-password"));
    s.delete("db-password");
    assertFalse(s.exists("db-password"));
    assertFalse(Files.exists(file.resolveSibling("secrets.json.lock")));
  }

  @Test
  public void listingNeedsNoKeyButReadingDoes() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    store(file, FIXTURE_KEY).create("a", "1");
    var locked = store(file, null);
    assertEquals(List.of("a"), locked.list());
    var e = assertThrows(LocalSecretException.class, () -> locked.read("a"));
    assertEquals(LocalSecretException.Kind.LOCKED, e.kind());
  }

  @Test
  public void aDifferentKeyIsWrongKey() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    store(file, FIXTURE_KEY).create("a", "1");
    var other = LocalSecretStore.encodeKey(new byte[32]);
    var e = assertThrows(LocalSecretException.class, () -> store(file, other).read("a"));
    assertEquals(LocalSecretException.Kind.WRONG_KEY, e.kind());
  }

  @Test
  public void aValueMovedToAnotherNameFailsToDecrypt() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var s = store(file, FIXTURE_KEY);
    s.create("a", "1");
    s.create("b", "2");
    var json = Files.readString(file);
    var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
    var root = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(json);
    var secrets = (com.fasterxml.jackson.databind.node.ObjectNode) root.get("secrets");
    secrets.set("b", secrets.get("a").deepCopy());
    Files.writeString(file, mapper.writeValueAsString(root));
    var e = assertThrows(LocalSecretException.class, () -> s.read("b"));
    assertEquals(LocalSecretException.Kind.WRONG_KEY, e.kind());
  }

  @Test
  public void aMalformedEntryIsWrongKeyLikeInNode() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var s = store(file, FIXTURE_KEY);
    s.create("a", "1");
    var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
    var root = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(file.toFile());
    var entry = (com.fasterxml.jackson.databind.node.ObjectNode) root.get("secrets").get("a");
    entry.put("nonce", "not base64!");
    Files.writeString(file, mapper.writeValueAsString(root));
    var e = assertThrows(LocalSecretException.class, () -> s.read("a"));
    assertEquals(LocalSecretException.Kind.WRONG_KEY, e.kind());
  }

  @Test
  public void missingAndDuplicateNames() throws Exception {
    var s = store(tmp.getRoot().toPath().resolve("secrets.json"), FIXTURE_KEY);
    var missing = assertThrows(LocalSecretException.class, () -> s.read("nope"));
    assertEquals(LocalSecretException.Kind.NOT_FOUND, missing.kind());
    assertEquals("nope", missing.secretName());
    s.create("a", "1");
    assertEquals(
        LocalSecretException.Kind.ALREADY_EXISTS,
        assertThrows(LocalSecretException.class, () -> s.create("a", "2")).kind());
  }

  @Test
  public void aNewerVersionIsRefused() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    Files.writeString(file, "{\"version\": 2, \"secrets\": {}}");
    assertEquals(
        LocalSecretException.Kind.NEWER_VERSION,
        assertThrows(LocalSecretException.class, () -> store(file, FIXTURE_KEY).list()).kind());
  }

  @Test
  public void unknownFieldsArePreserved() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var s = store(file, FIXTURE_KEY);
    s.create("a", "1");
    var text = Files.readString(file).replaceFirst("\\{", "{\"futureField\": 42,");
    Files.writeString(file, text);
    s.create("b", "2");
    assertTrue(Files.readString(file).contains("\"futureField\""));
  }

  @Test
  public void updateKeepsTheCreationTime() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    store(file, FIXTURE_KEY).create("a", "1");
    var later = Clock.fixed(Instant.parse("2027-01-02T03:04:05Z"), ZoneOffset.UTC);
    new LocalSecretStore(file, LocalSecretStore.decodeKey(FIXTURE_KEY), later).update("a", "2");
    var entry =
        new com.fasterxml.jackson.databind.ObjectMapper()
            .readTree(Files.readString(file))
            .path("secrets")
            .path("a");
    assertEquals("2026-10-18T14:02:11Z", entry.path("created").asText());
    assertEquals("2027-01-02T03:04:05Z", entry.path("updated").asText());
  }

  @Test
  public void deleteOfAMissingNameLeavesTheFile() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var s = store(file, FIXTURE_KEY);
    s.create("a", "1");
    var before = Files.readString(file);
    assertEquals(
        LocalSecretException.Kind.NOT_FOUND,
        assertThrows(LocalSecretException.class, () -> s.delete("missing")).kind());
    assertEquals(before, Files.readString(file));
    assertFalse(Files.exists(file.resolveSibling("secrets.json.lock")));
  }

  @Test
  public void updateAndDeleteWithNoFileCreateNothing() throws Exception {
    var directory = tmp.getRoot().toPath().resolve("enso");
    var s = store(directory.resolve("secrets.json"), FIXTURE_KEY);
    assertEquals(
        LocalSecretException.Kind.NOT_FOUND,
        assertThrows(LocalSecretException.class, () -> s.update("a", "1")).kind());
    assertEquals(
        LocalSecretException.Kind.NOT_FOUND,
        assertThrows(LocalSecretException.class, () -> s.delete("a")).kind());
    assertFalse(Files.exists(directory));
  }

  @Test
  public void anInterruptedThreadStillSaves() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var lock = file.resolveSibling("secrets.json.lock");
    for (var name : List.of("plain", "past-a-stale-lock")) {
      if (name.startsWith("past")) {
        Files.writeString(lock, "a stalled writer");
        Files.setLastModifiedTime(
            lock, java.nio.file.attribute.FileTime.from(Instant.now().minusSeconds(60)));
      }
      Thread.currentThread().interrupt();
      try {
        store(file, FIXTURE_KEY).create(name, "v");
        assertTrue(name, Thread.currentThread().isInterrupted());
      } finally {
        Thread.interrupted();
      }
    }
    assertEquals(List.of("past-a-stale-lock", "plain"), store(file, FIXTURE_KEY).list());
    assertFalse(Files.exists(lock));
  }

  @Test
  public void textAfterTheObjectIsRefused() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var text = "{\"version\": 1, \"secrets\": {}} hunter2-made-up";
    Files.writeString(file, text);
    var error =
        assertThrows(java.io.IOException.class, () -> store(file, FIXTURE_KEY).create("a", "v"));
    assertEquals("The secrets file is not valid JSON: " + file, error.getMessage());
    assertEquals(text, Files.readString(file));
  }

  @Test
  public void theOtherValidationErrorsNameTheFile() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    Files.writeString(file, "[]");
    assertEquals(
        "The local secrets file is not a JSON object: " + file,
        assertThrows(java.io.IOException.class, () -> store(file, FIXTURE_KEY).list())
            .getMessage());
    Files.writeString(file, "{\"version\": 2, \"secrets\": {}}");
    assertEquals(
        "The local secrets file was written by a newer version of Enso: " + file,
        assertThrows(LocalSecretException.class, () -> store(file, FIXTURE_KEY).list())
            .getMessage());
  }

  @Test
  public void aFailedCheckIsNotHiddenByAFailedCleanUp() throws Exception {
    var directory = tmp.newFolder("masked").toPath();
    var file = directory.resolve("secrets.json");
    store(file, FIXTURE_KEY).create("first", "1");
    var s = store(file, FIXTURE_KEY);
    s.lockFiles =
        new SecretsLockFile.FileCalls() {
          @Override
          public String read(Path path) throws java.io.IOException {
            // The check reads the lock with the temporary file written: make that one
            // impossible to delete, a folder that is not empty.
            try (var beside = Files.list(directory)) {
              var temporary =
                  beside
                      .filter(p -> p.toString().endsWith(".tmp") && Files.isRegularFile(p))
                      .findFirst();
              if (temporary.isPresent()) {
                Files.delete(temporary.get());
                Files.createDirectory(temporary.get());
                Files.createFile(temporary.get().resolve("held"));
                return "the next writer";
              }
            }
            return SecretsLockFile.FileCalls.super.read(path);
          }
        };
    var error = assertThrows(java.io.IOException.class, () -> s.create("a", "v"));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Could not lock "));
    assertEquals(1, error.getSuppressed().length);
  }

  @Test
  public void temporaryFilesAKilledWriterLeftAreRemovedByAWrite() throws Exception {
    var directory = tmp.newFolder("left").toPath();
    var file = directory.resolve("secrets.json");
    var left = directory.resolve("secrets.json.0f8fad5b-d9cb-469f-a165-70867728950e.tmp");
    // What versions before this one named it.
    var shared = directory.resolve("secrets.json.tmp");
    var fresh = directory.resolve("secrets.json.7c9e6679-7425-40de-944b-e07fc1f90ae7.tmp");
    var another = directory.resolve("secrets.json.backup.tmp");
    for (var written : List.of(left, shared, fresh, another)) {
      Files.writeString(written, "");
    }
    for (var old : List.of(left, shared, another)) {
      Files.setLastModifiedTime(
          old, java.nio.file.attribute.FileTime.from(Instant.now().minusSeconds(60)));
    }
    store(file, FIXTURE_KEY).create("a", "v");
    assertFalse(Files.exists(left));
    assertFalse(Files.exists(shared));
    assertTrue(Files.exists(fresh));
    assertTrue(Files.exists(another));
  }

  @Test
  public void aFileThatIsNotJsonIsReportedWithoutQuotingIt() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    // Made up: what a wrong ENSO_SECRETS_FILE might point at.
    Files.writeString(file, "hunter2-made-up");
    var s = store(file, FIXTURE_KEY);
    for (var call :
        List.<org.junit.function.ThrowingRunnable>of(
            s::list, () -> s.read("a"), () -> s.create("a", "v"), () -> s.delete("a"))) {
      var error = assertThrows(java.io.IOException.class, call);
      assertEquals("The secrets file is not valid JSON: " + file, error.getMessage());
      assertNull(error.getCause());
    }
    assertEquals("hunter2-made-up", Files.readString(file));
  }

  /*
   * The interleaving: the writer takes the lock, stalls for over 30 s and is taken over; it must
   * not then replace the file. The clock is read under the lock, so it stands for the stall.
   */
  @Test
  public void aWriterWhoseLockWasTakenOverBeforeItCommittedWritesNothing() throws Exception {
    var directory = tmp.newFolder("taken").toPath();
    var file = directory.resolve("secrets.json");
    store(file, FIXTURE_KEY).create("first", "1");
    var before = Files.readString(file);
    var lock = directory.resolve("secrets.json.lock");
    var takenOver =
        new Clock() {
          @Override
          public Instant instant() {
            try {
              Files.writeString(lock, "the next writer");
            } catch (java.io.IOException e) {
              throw new java.io.UncheckedIOException(e);
            }
            return clock.instant();
          }

          @Override
          public ZoneId getZone() {
            return ZoneOffset.UTC;
          }

          @Override
          public Clock withZone(ZoneId zone) {
            return this;
          }
        };
    var s = new LocalSecretStore(file, LocalSecretStore.decodeKey(FIXTURE_KEY), takenOver);
    var error = assertThrows(java.io.IOException.class, () -> s.create("a", "v"));
    assertTrue(error.getMessage(), error.getMessage().startsWith("Could not lock "));
    assertEquals(before, Files.readString(file));
    assertEquals("the next writer", Files.readString(lock));
    try (var left = Files.list(directory)) {
      assertEquals(2, left.count());
    }
  }

  @Test
  public void aStaleLockIsTakenOver() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    var lock = file.resolveSibling("secrets.json.lock");
    Files.writeString(lock, "");
    Files.setLastModifiedTime(
        lock, java.nio.file.attribute.FileTime.from(Instant.now().minusSeconds(60)));
    store(file, FIXTURE_KEY).create("a", "1");
    assertFalse(Files.exists(lock));
  }

  @Test
  public void theFirstWriteRecordsTheKey() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    store(file, FIXTURE_KEY).create("a", "1");
    var root = new com.fasterxml.jackson.databind.ObjectMapper().readTree(Files.readString(file));
    assertEquals(1, root.get("version").asInt());
    assertEquals(
        LocalSecretStore.keyId(LocalSecretStore.decodeKey(FIXTURE_KEY)),
        root.get("keyId").asText());
    assertEquals("2026-10-18T14:02:11Z", root.get("keyCreated").asText());
  }

  @Test
  public void anEmptyFileUnderAnotherKeyAdoptsTheCurrentKey() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    Files.writeString(
        file,
        "{\"version\": 1, \"keyId\": \"0123456789abcdef\", \"keyCreated\":"
            + " \"2020-01-01T00:00:00Z\", \"futureField\": 42, \"secrets\": {}}");
    var s = store(file, FIXTURE_KEY);
    s.create("a", "1");
    assertEquals("1", s.read("a"));
    var root = new com.fasterxml.jackson.databind.ObjectMapper().readTree(Files.readString(file));
    assertEquals(
        LocalSecretStore.keyId(LocalSecretStore.decodeKey(FIXTURE_KEY)),
        root.get("keyId").asText());
    assertEquals("2026-10-18T14:02:11Z", root.get("keyCreated").asText());
    assertEquals(42, root.get("futureField").asInt());
  }

  @Test
  public void aFileWithSecretsUnderAnotherKeyRefusesWrites() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    store(file, FIXTURE_KEY).create("a", "1");
    var before = Files.readString(file);
    var other = store(file, LocalSecretStore.encodeKey(new byte[32]));
    assertEquals(
        LocalSecretException.Kind.WRONG_KEY,
        assertThrows(LocalSecretException.class, () -> other.create("b", "2")).kind());
    assertEquals(before, Files.readString(file));
  }

  @Test
  public void objectPrototypeNamesAreOrdinaryNames() throws Exception {
    // The Node store must special-case these; pin that Java agrees.
    var s = store(tmp.getRoot().toPath().resolve("secrets.json"), FIXTURE_KEY);
    for (var name : List.of("__proto__", "constructor", "prototype")) {
      s.create(name, "v-" + name);
    }
    assertEquals(List.of("__proto__", "constructor", "prototype"), s.list());
    assertEquals("v-__proto__", s.read("__proto__"));
  }
}
