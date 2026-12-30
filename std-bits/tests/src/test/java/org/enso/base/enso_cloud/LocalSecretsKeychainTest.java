package org.enso.base.enso_cloud;

import static org.junit.Assert.*;

import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class LocalSecretsKeychainTest {
  static final String FIXTURE_KEY = LocalSecretStoreTest.FIXTURE_KEY;

  @Rule public TemporaryFolder tmp = new TemporaryFolder();

  private final KeychainReader original = LocalSecrets.keychainReader;

  @After
  public void restoreReader() {
    LocalSecrets.keychainReader = original;
  }

  @Test
  public void theKeychainSupplierReadsTheConventionItem() {
    var asked = new ArrayList<List<String>>();
    LocalSecrets.keychainReader =
        (service, account) -> {
          asked.add(List.of(service, account));
          return "Enso".equals(service) && "secrets-key".equals(account) ? FIXTURE_KEY : null;
        };
    assertArrayEquals(LocalSecretStore.decodeKey(FIXTURE_KEY), LocalSecrets.keychain.get());
    assertEquals(List.of(List.of("Enso", "secrets-key")), asked);
  }

  @Test
  public void surroundingWhitespaceInTheItemIsIgnored() {
    LocalSecrets.keychainReader = (service, account) -> FIXTURE_KEY + "\n";
    assertArrayEquals(LocalSecretStore.decodeKey(FIXTURE_KEY), LocalSecrets.keychain.get());
  }

  @Test
  public void aMissingItemIsNoKey() {
    LocalSecrets.keychainReader = (service, account) -> null;
    assertNull(LocalSecrets.keychain.get());
  }

  private static final String DAMAGED =
      "The secrets key in your keychain is damaged. Your saved secrets cannot be read without it."
          + " Repair or restore the key, then restart Enso, or reset your secrets in Enso's"
          + " Settings.";

  @Test
  public void anEmptyItemIsNoKey() {
    LocalSecrets.keychainReader = (service, account) -> "";
    assertNull(LocalSecrets.keychain.get());
  }

  @Test
  public void anItemThatIsNotAKeyIsADamagedKey() {
    for (var item : List.of("hunter2 is not a key!!", "AAEC", "   ")) {
      LocalSecrets.keychainReader = (service, account) -> item;
      var error = assertThrows(LocalSecretException.class, () -> LocalSecrets.keychain.get());
      assertEquals("DAMAGED_KEY", error.kind().name());
      // Fixed words: nothing of the item, and no cause that might quote it.
      assertEquals(DAMAGED, error.getMessage());
      assertNull(error.getCause());
    }
  }

  /* The app's `decodeKey` is tested with the same texts. */
  @Test
  public void theAppAndTheEngineAgreeOnWhatIsAKey() throws Exception {
    var texts =
        new com.fasterxml.jackson.databind.ObjectMapper()
            .readTree(LocalSecretStoreTest.FIXTURES.resolve("key-texts.json").toFile());
    var key = LocalSecretStore.decodeKey(FIXTURE_KEY);
    var wrong = new ArrayList<String>();
    for (var text : texts.get("accepted")) {
      try {
        assertArrayEquals(key, LocalSecretStore.decodeKey(text.asText()));
      } catch (IllegalArgumentException e) {
        wrong.add("refused " + text);
      }
    }
    for (var text : texts.get("rejected")) {
      try {
        LocalSecretStore.decodeKey(text.asText());
        wrong.add("accepted " + text);
      } catch (IllegalArgumentException e) {
        // As it should be.
      }
    }
    assertEquals(List.of(), wrong);
    assertEquals(14, texts.get("accepted").size());
    assertEquals(16, texts.get("rejected").size());
  }

  /* The app's keyring library fails to read such an item, so it is unreadable, not damaged. */
  @Test
  public void bytesThatAreNotTextAreNotAnItem() {
    var utf8 = java.nio.charset.StandardCharsets.UTF_8;
    var utf16 = java.nio.charset.StandardCharsets.UTF_16LE;
    assertNull(OsKeychain.textOf(new byte[] {(byte) 0xff, 'a'}, utf8));
    assertNull(OsKeychain.textOf(new byte[] {'a', 0, 'b'}, utf16));
    assertEquals("ab", OsKeychain.textOf(new byte[] {'a', 0, 'b', 0}, utf16));
    assertEquals("ab", OsKeychain.textOf(new byte[] {'a', 'b'}, utf8));
  }

  @Test
  public void aDamagedKeyStopsOnlyWhatNeedsTheKey() throws Exception {
    var home = tmp.getRoot().toPath();
    var file = home.resolve(".enso").resolve("secrets.json");
    LocalSecrets.open(null, FIXTURE_KEY, home, () -> null).create("a", "1");
    var before = Files.readString(file);
    LocalSecrets.keychainReader = (service, account) -> "damaged";
    var s = LocalSecrets.open(null, null, home, LocalSecrets.keychain);
    assertEquals(List.of("a"), s.list());
    assertTrue(s.exists("a"));
    for (var call :
        List.<org.junit.function.ThrowingRunnable>of(
            () -> s.read("a"),
            () -> s.create("b", "2"),
            () -> s.update("a", "2"),
            () -> s.delete("a"))) {
      assertEquals("DAMAGED_KEY", assertThrows(LocalSecretException.class, call).kind().name());
    }
    // The engine only reports.
    assertEquals(before, Files.readString(file));
    // A key from the environment is used, whatever the keychain holds.
    assertEquals("1", LocalSecrets.open(null, FIXTURE_KEY, home, LocalSecrets.keychain).read("a"));
  }

  @Test
  public void aFailingReaderIsNoKey() {
    LocalSecrets.keychainReader =
        (service, account) -> {
          throw new IllegalStateException("no keyring daemon");
        };
    assertNull(LocalSecrets.keychain.get());
    LocalSecrets.keychainReader =
        (service, account) -> {
          throw new UnsatisfiedLinkError("libsecret-1.so.0: cannot open shared object file");
        };
    assertNull(LocalSecrets.keychain.get());
  }

  @Test
  public void withAKeychainKeyTheStoreIsUnlocked() throws Exception {
    LocalSecrets.keychainReader = (service, account) -> FIXTURE_KEY;
    var s = LocalSecrets.open(null, null, tmp.getRoot().toPath(), LocalSecrets.keychain);
    s.create("a", "1");
    assertEquals("1", s.read("a"));
  }

  @Test
  public void listAndExistsNeverReadTheKeychain() throws Exception {
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    LocalSecrets.open(file.toString(), FIXTURE_KEY, tmp.getRoot().toPath(), () -> null)
        .create("a", "1");
    var reads = new AtomicInteger();
    LocalSecrets.keychainReader =
        (service, account) -> {
          reads.incrementAndGet();
          return FIXTURE_KEY;
        };
    LocalSecrets.testOverride =
        () ->
            LocalSecrets.open(file.toString(), null, tmp.getRoot().toPath(), LocalSecrets.keychain);
    try {
      assertEquals(List.of("a"), LocalSecrets.list());
      assertTrue(LocalSecrets.exists("a"));
      assertFalse(LocalSecrets.exists("b"));
      assertEquals(0, reads.get());

      assertEquals("1", LocalSecrets.read("a"));
      assertEquals(1, reads.get());
      LocalSecrets.update("a", "2");
      assertEquals(2, reads.get());
    } finally {
      LocalSecrets.testOverride = null;
    }
  }

  @Test
  public void theEnvironmentKeyComesBeforeTheKeychain() throws Exception {
    LocalSecrets.keychainReader =
        (service, account) -> {
          throw new AssertionError("keychain must not be read");
        };
    var s = LocalSecrets.open(null, FIXTURE_KEY, tmp.getRoot().toPath(), LocalSecrets.keychain);
    s.create("a", "1");
    assertEquals("1", s.read("a"));
  }

  @Test
  public void keychainOffNeverReadsTheKeychainSoTheStoreIsLocked() throws Exception {
    LocalSecrets.keychainReader =
        (service, account) -> {
          throw new AssertionError("keychain must not be read");
        };
    var file = tmp.getRoot().toPath().resolve("secrets.json");
    for (var off : List.of("off", "OFF", " off ")) {
      var s =
          LocalSecrets.open(
              file.toString(), null, off, tmp.getRoot().toPath(), LocalSecrets.keychain);
      var e = assertThrows(LocalSecretException.class, () -> s.create("a", "1"));
      assertEquals(LocalSecretException.Kind.LOCKED, e.kind());
    }
  }

  @Test
  public void keychainOffStillHonoursTheEnvironmentKey() throws Exception {
    LocalSecrets.keychainReader =
        (service, account) -> {
          throw new AssertionError("keychain must not be read");
        };
    var s =
        LocalSecrets.open(null, FIXTURE_KEY, "off", tmp.getRoot().toPath(), LocalSecrets.keychain);
    s.create("a", "1");
    assertEquals("1", s.read("a"));
  }

  @Test
  public void onlyOffTurnsTheKeychainOff() throws Exception {
    LocalSecrets.keychainReader = (service, account) -> FIXTURE_KEY;
    for (var value : java.util.Arrays.asList(null, "", "on", "0", "false")) {
      assertFalse(LocalSecrets.keychainDisabled(value));
      var dir = tmp.newFolder();
      var s = LocalSecrets.open(null, null, value, dir.toPath(), LocalSecrets.keychain);
      s.create("a", "1");
      assertEquals("1", s.read("a"));
    }
  }

  @Test
  public void theWindowsTargetIsAccountDotService() {
    assertEquals("secrets-key.Enso", OsKeychain.windowsTarget("Enso", "secrets-key"));
  }

  @Test
  public void theOsReaderNeverThrows() {
    // This is the real reader. If JNA is on the test classpath it does query the OS keychain, but
    // only by reading, never creating or changing an item, and only for an account that does not
    // exist. Without JNA, or without a keychain service, it must still say "no item" rather than
    // throw.
    assertNull(new OsKeychain().read("Enso", "no-such-account-for-tests"));
  }
}
