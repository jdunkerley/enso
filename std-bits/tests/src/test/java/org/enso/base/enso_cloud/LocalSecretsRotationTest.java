package org.enso.base.enso_cloud;

import static org.junit.Assert.*;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/**
 * A run from a terminal while the app rotates the key. The app saves the new key as {@code
 * secrets-key-next}, rewrites the file, saves it as {@code secrets-key} and drops the first item;
 * here the engine has read {@code secrets-key} just before. The keychain is a map.
 */
public class LocalSecretsRotationTest {
  private static final String OLD = LocalSecretStoreTest.FIXTURE_KEY;
  private static final String NEW = LocalSecretStore.encodeKey(filled(7));
  private static final String OTHER = LocalSecretStore.encodeKey(filled(9));
  private static final String KEY = "secrets-key";
  private static final String PENDING = "secrets-key-next";

  @Rule public TemporaryFolder tmp = new TemporaryFolder();

  private final KeychainReader original = LocalSecrets.keychainReader;
  private final Map<String, String> items = new HashMap<>();
  private final List<String> reads = new ArrayList<>();
  // Run once, just after the engine first reads the key.
  private Runnable rotation = () -> {};
  private Path home;
  private Path file;

  private static byte[] filled(int value) {
    var key = new byte[32];
    java.util.Arrays.fill(key, (byte) value);
    return key;
  }

  private static LocalSecretStore store(Path path, String key) {
    return new LocalSecretStore(path, LocalSecretStore.decodeKey(key), Clock.systemUTC());
  }

  /** The store a run from a terminal gets: no {@code ENSO_SECRETS_KEY}, so the keychain's key. */
  private LocalSecretStore terminal() {
    return LocalSecrets.open(
        file.toString(), null, null, home, LocalSecrets.keychain, LocalSecrets.pendingKeychain);
  }

  @Before
  public void aFileUnderTheOldKey() throws IOException {
    home = tmp.getRoot().toPath();
    file = home.resolve("secrets.json");
    store(file, OLD).create("a", "1");
    items.put(KEY, OLD);
    LocalSecrets.keychainReader =
        (service, account) -> {
          reads.add(account);
          var value = items.get(account);
          if (account.equals(KEY)) {
            var now = rotation;
            rotation = () -> {};
            now.run();
          }
          return value;
        };
  }

  @After
  public void restoreReader() {
    LocalSecrets.keychainReader = original;
  }

  /** The file is under the new key, and {@code secrets-key} is not replaced yet. */
  private Runnable fileRewritten(Path rotated) {
    return () -> {
      items.put(PENDING, NEW);
      try {
        Files.copy(rotated, file, StandardCopyOption.REPLACE_EXISTING);
      } catch (IOException e) {
        throw new UncheckedIOException(e);
      }
    };
  }

  private Runnable finished(Path rotated) {
    var rewritten = fileRewritten(rotated);
    return () -> {
      rewritten.run();
      items.put(KEY, NEW);
      items.remove(PENDING);
    };
  }

  private Path rotatedFile() throws IOException {
    var rotated = home.resolve("rotated.json");
    Files.deleteIfExists(rotated);
    store(rotated, NEW).create("a", "1");
    return rotated;
  }

  @Test
  public void aReadBeforeTheKeyIsReplacedUsesThePendingOne() throws IOException {
    rotation = fileRewritten(rotatedFile());
    assertEquals("1", terminal().read("a"));
  }

  @Test
  public void aReadOvertakenByTheWholeRotationReadsTheKeyAgain() throws IOException {
    rotation = finished(rotatedFile());
    assertEquals("1", terminal().read("a"));
  }

  @Test
  public void writesDuringARotationKeepTheFileUnderTheNewKey() throws IOException {
    interface Write {
      void on(LocalSecretStore store) throws IOException;
    }
    for (Write write :
        List.<Write>of(s -> s.create("b", "2"), s -> s.update("a", "2"), s -> s.delete("a"))) {
      Files.deleteIfExists(file);
      store(file, OLD).create("a", "1");
      items.put(KEY, OLD);
      items.remove(PENDING);
      rotation = fileRewritten(rotatedFile());

      write.on(terminal());

      // Every value left is one the new key reads.
      var after = store(file, NEW);
      for (var name : after.list()) {
        assertNotNull(after.read(name));
      }
    }
  }

  @Test
  public void anEmptyFileIsNotGivenTheOldKeyBack() throws IOException {
    store(file, OLD).delete("a");
    var rotated = rotatedFile();
    store(rotated, NEW).delete("a");
    rotation = fileRewritten(rotated);

    terminal().create("b", "2");

    assertEquals("2", store(file, NEW).read("b"));
  }

  @Test
  public void aKeyThatFitsNothingIsStillWrongKey() throws IOException {
    items.put(KEY, OTHER);
    for (var pending : new String[] {null, NEW, "damaged"}) {
      items.put(PENDING, pending);
      var before = Files.readString(file);
      var read = assertThrows(LocalSecretException.class, () -> terminal().read("a"));
      var write = assertThrows(LocalSecretException.class, () -> terminal().create("b", "2"));
      assertEquals(LocalSecretException.Kind.WRONG_KEY, read.kind());
      assertEquals(LocalSecretException.Kind.WRONG_KEY, write.kind());
      assertEquals(before, Files.readString(file));
    }
  }

  @Test
  public void theKeyThatFitsIsReadOnce() throws IOException {
    assertEquals("1", terminal().read("a"));
    assertEquals(List.of(KEY), reads);
  }

  @Test
  public void anEnvironmentKeyIsNeverSwappedForTheKeychains() {
    var store =
        LocalSecrets.open(
            file.toString(),
            OTHER,
            null,
            home,
            LocalSecrets.keychain,
            LocalSecrets.pendingKeychain);
    var error = assertThrows(LocalSecretException.class, () -> store.read("a"));
    assertEquals(LocalSecretException.Kind.WRONG_KEY, error.kind());
    assertEquals(List.of(), reads);
  }
}
