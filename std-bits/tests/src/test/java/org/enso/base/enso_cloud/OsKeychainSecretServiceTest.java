package org.enso.base.enso_cloud;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * The real Linux keychain reader against a real Secret Service. It stores items, so run it only
 * with a throwaway one: a D-Bus session of its own ({@code dbus-run-session}) with a keyring daemon
 * on a temporary home, {@code secret-tool} on the PATH and {@code
 * ENSO_TEST_SECRET_SERVICE=throwaway}. CI has none, so it is skipped there.
 *
 * <p>JNA is not on this project's test classpath, so add it for the run: before {@code testOnly},
 * run {@code set `std-tests` / libraryDependencies += "net.java.dev.jna" % "jna" % "5.14.0" %
 * Test}, with the version that {@code jnaVersion} has. It is not there for good, because {@code
 * LocalSecretsKeychainTest} would then read the keychain of whoever runs it.
 */
public class OsKeychainSecretServiceTest {
  private static final String ACCOUNT = "secrets-key";

  // Never the app's `Enso`.
  private final String service = "enso-test-" + UUID.randomUUID();

  private static boolean throwaway() {
    return "throwaway".equals(System.getenv("ENSO_TEST_SECRET_SERVICE"));
  }

  @Before
  public void onlyWithAThrowawayService() {
    assumeTrue(throwaway());
  }

  @After
  public void removeTheItems() throws Exception {
    if (throwaway()) {
      secretTool("", "clear", "service", service);
    }
  }

  @Test
  public void theOneMatchingItemIsRead() throws Exception {
    store("first", "a");
    assertEquals("first", new OsKeychain().read(service, ACCOUNT));
  }

  /* The app's keyring library calls this ambiguous, so to the app the keychain is unreadable. */
  @Test
  public void severalMatchingItemsAreUnreadable() throws Exception {
    store("first", "a");
    // Read while it is the only one, so that null below can only mean that there are two.
    assertEquals("first", new OsKeychain().read(service, ACCOUNT));
    store("second", "b");
    assertNull(new OsKeychain().read(service, ACCOUNT));
  }

  /** Stores an item; {@code target} is an extra attribute, which keeps two items apart. */
  private void store(String value, String target) throws Exception {
    secretTool(
        value,
        "store",
        "--label=enso-test",
        "service",
        service,
        "username",
        ACCOUNT,
        "target",
        target);
  }

  private static void secretTool(String input, String... arguments) throws Exception {
    var command = new ArrayList<>(List.of("secret-tool"));
    command.addAll(List.of(arguments));
    var process =
        new ProcessBuilder(command).inheritIO().redirectInput(ProcessBuilder.Redirect.PIPE);
    var running = process.start();
    try (var stdin = running.getOutputStream()) {
      stdin.write(input.getBytes(StandardCharsets.UTF_8));
    }
    assertTrue(running.waitFor(30, TimeUnit.SECONDS));
    assertEquals(0, running.exitValue());
  }
}
