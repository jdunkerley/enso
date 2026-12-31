package org.enso.base.enso_cloud;

import static org.junit.Assert.*;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Clock;
import java.util.concurrent.TimeUnit;
import org.junit.*;
import org.junit.rules.TemporaryFolder;

/**
 * The engine's store and the app's, run by Node from its sources, write one secrets file at the
 * same time: they keep each other out with the same lock file, and read what the other wrote.
 */
public class SecretsCrossLanguageTest {
  private static final int EACH = 200;
  // The forked test JVM runs in std-bits/tests.
  private static final Path REPOSITORY = Path.of("..", "..").toAbsolutePath().normalize();

  @Rule public TemporaryFolder tmp = new TemporaryFolder();

  @Test(timeout = 180_000)
  public void theEngineAndTheAppWriteOneFileAtOnce() throws Exception {
    var directory = tmp.newFolder("secrets").toPath();
    var file = directory.resolve("secrets.json");
    File errors = tmp.newFile("node.log");
    var node =
        new ProcessBuilder(
                "node",
                "--experimental-transform-types",
                Path.of("src", "test", "node", "secretsStoreWriter.mjs").toString(),
                REPOSITORY
                    .resolve("app/project-manager-shim/src/localSecrets/index.ts")
                    .toUri()
                    .toString(),
                file.toString(),
                LocalSecretStoreTest.FIXTURE_KEY,
                "app-",
                Integer.toString(EACH))
            .redirectError(errors)
            .start();
    var engine =
        new LocalSecretStore(
            file, LocalSecretStore.decodeKey(LocalSecretStoreTest.FIXTURE_KEY), Clock.systemUTC());
    try (var output = node.inputReader()) {
      var ready = output.readLine();
      assertEquals(Files.readString(errors.toPath()), "ready", ready);
      node.getOutputStream().write("go\n".getBytes(StandardCharsets.UTF_8));
      node.getOutputStream().flush();
      for (var i = 0; i < EACH; i++) {
        engine.create("engine-" + i, "value " + i);
      }
      assertTrue(node.waitFor(120, TimeUnit.SECONDS));
      assertEquals(Files.readString(errors.toPath()), 0, node.exitValue());
    } finally {
      node.destroyForcibly();
    }

    assertEquals(2 * EACH, engine.list().size());
    for (var i = 0; i < EACH; i++) {
      assertEquals("value " + i, engine.read("app-" + i));
      assertEquals("value " + i, engine.read("engine-" + i));
    }
    try (var left = Files.list(directory)) {
      assertEquals(1, left.count());
    }
  }
}
