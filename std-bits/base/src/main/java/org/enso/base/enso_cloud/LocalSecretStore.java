package org.enso.base.enso_cloud;

import com.fasterxml.jackson.core.util.DefaultIndenter;
import com.fasterxml.jackson.core.util.DefaultPrettyPrinter;
import com.fasterxml.jackson.core.util.Separators;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The local secrets file: an encrypted {@code secrets.json} shared with the app's Node store.
 *
 * <p>Format: {@code {"version": 1, "keyId", "keyCreated", "secrets": {name: {"nonce", "value",
 * "created", "updated"}}}}. Each value is AES-256-GCM encrypted with a fresh 12-byte nonce, and the
 * secret name as the additional authenticated data. Decrypted values are only ever returned to the
 * package, never to Enso.
 */
final class LocalSecretStore {
  static final int VERSION = 1;

  private static final int KEY_BYTES = 32;
  private static final int NONCE_BYTES = 12;
  private static final int TAG_BITS = 128;

  private static final Logger LOGGER = LoggerFactory.getLogger(LocalSecretStore.class);
  // Trailing content is refused, or a save would drop it.
  private static final ObjectMapper MAPPER =
      new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
  // What follows the secrets file's name in a temporary file of either store.
  private static final Pattern TEMPORARY_SUFFIX = Pattern.compile("\\.(?:[0-9a-f-]{36}\\.)?tmp");
  private static final Duration TEMPORARY_MAX_AGE = Duration.ofSeconds(30);
  // Two-space indent, LF line endings and `"key": value`, as Node and prettier write JSON.
  private static final DefaultPrettyPrinter PRINTER =
      new DefaultPrettyPrinter()
          .withSeparators(
              Separators.createDefaultInstance()
                  .withObjectFieldValueSpacing(Separators.Spacing.AFTER))
          .withObjectIndenter(new DefaultIndenter("  ", "\n"))
          .withArrayIndenter(new DefaultIndenter("  ", "\n"));
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final Pattern KEY_TEXT = Pattern.compile("([A-Za-z0-9_-]*)={0,2}");

  private final Path file;
  private final Supplier<byte[]> keySource;
  private final Clock clock;
  // Replaced by tests, to have the lock's file operations refused.
  SecretsLockFile.FileCalls lockFiles = SecretsLockFile.FILES;
  // Where else to look when the key does not fit the file: Note [A Key Read During A Rotation].
  List<Supplier<byte[]>> otherKeys = List.of();
  private boolean keyResolved = false;
  private byte[] resolvedKey;

  LocalSecretStore(Path file, byte[] keyOrNull, Clock clock) {
    this(file, () -> keyOrNull, clock);
  }

  /**
   * The key is resolved on first use, and only by the operations that need it: {@link #list} and
   * {@link #exists} never ask, so they cause no keychain prompt. {@code keySource} may return
   * {@code null} for "no key".
   */
  LocalSecretStore(Path file, Supplier<byte[]> keySource, Clock clock) {
    this.file = file;
    this.keySource = keySource;
    this.clock = clock;
  }

  private synchronized byte[] key() {
    if (!keyResolved) {
      resolvedKey = keySource.get();
      keyResolved = true;
    }
    return resolvedKey;
  }

  /* Note [A Key Read During A Rotation]
   * ===================================
   * The app rotates the key in four steps (Note [Crash-Safe Key Rotation] in its secretsKey.ts): it
   * saves the new key as the keychain item `secrets-key-next`, rewrites the file under it, saves it
   * as `secrets-key`, and deletes `secrets-key-next`. A run from a terminal is not held back by a
   * rotation, so it can read the old `secrets-key` and then the rewritten file. It then looks at
   * `secrets-key-next` and, if that does not fit either, at `secrets-key` again: the second is saved
   * before the first is deleted, so one of the two is the new key. A rotation that stopped after
   * rewriting the file is read by the first too, as the app's next start would settle it.
   *
   * Only a key whose id is the file's is ever taken, and only when the key came from the keychain:
   * `ENSO_SECRETS_KEY` is used as it is. */

  /** The key for a file written with {@code fileKeyId}, or the one already read when none fits. */
  private synchronized byte[] keyFor(String fileKeyId) {
    var key = key();
    if (keyId(key).equals(fileKeyId)) {
      return key;
    }
    for (var other : otherKeys) {
      byte[] found;
      try {
        found = other.get();
      } catch (LocalSecretException e) {
        // A damaged item is not the file's key.
        continue;
      }
      if (found != null && keyId(found).equals(fileKeyId)) {
        resolvedKey = found;
        return found;
      }
    }
    return key;
  }

  List<String> list() throws IOException {
    var root = readRoot();
    var names = new ArrayList<String>();
    if (root != null) {
      secretsOf(root).fieldNames().forEachRemaining(names::add);
    }
    names.sort(null);
    return names;
  }

  boolean exists(String name) throws IOException {
    var root = readRoot();
    return root != null && secretsOf(root).has(name);
  }

  String read(String name) throws IOException {
    var key = key();
    if (key == null) {
      throw LocalSecretException.locked();
    }
    var root = readRoot();
    var entry = root == null ? null : secretsOf(root).get(name);
    if (entry == null) {
      throw notFound(name);
    }
    var fileKeyId = root.path("keyId").asText();
    if (!keyId(keyFor(fileKeyId)).equals(fileKeyId)) {
      throw LocalSecretException.wrongKey();
    }
    return decrypt(name, entry.path("nonce").asText(), entry.path("value").asText());
  }

  void create(String name, String value) throws IOException {
    write(
        (root, now) -> {
          var secrets = secretsOf(root);
          if (secrets.has(name)) {
            throw new LocalSecretException(
                LocalSecretException.Kind.ALREADY_EXISTS,
                "A secret with the name \"" + name + "\" already exists.");
          }
          var entry = encrypt(name, value);
          entry.put("created", now);
          entry.put("updated", now);
          secrets.set(name, entry);
        });
  }

  void update(String name, String value) throws IOException {
    requireFile(name);
    write(
        (root, now) -> {
          var secrets = secretsOf(root);
          if (!(secrets.get(name) instanceof ObjectNode old)) {
            throw notFound(name);
          }
          var entry = encrypt(name, value);
          entry.put("created", old.path("created").asText(now));
          entry.put("updated", now);
          secrets.set(name, entry);
        });
  }

  void delete(String name) throws IOException {
    requireFile(name);
    write(
        (root, now) -> {
          if (secretsOf(root).remove(name) == null) {
            throw notFound(name);
          }
        });
  }

  /* Note [What Counts As A Key]
   * ===========================
   * The app and the engine read the same keychain item and ENSO_SECRETS_KEY, and each decides
   * whether the text is a key: one rule for both, or one calls damaged what the other uses. Around
   * the key there may be whitespace (as JavaScript knows it, a byte order mark and a non-breaking
   * space included) and control characters up to U+0020. The key is base64url with up to two `=`,
   * and 32 bytes. The app's `decodeKey` follows the same rule, and
   * test/fixtures/local-secrets/key-texts.json holds both to it. */
  static byte[] decodeKey(String text) {
    int start = 0;
    int end = text.length();
    while (start < end && isAroundKey(text.charAt(start))) {
      start++;
    }
    while (end > start && isAroundKey(text.charAt(end - 1))) {
      end--;
    }
    var matcher = KEY_TEXT.matcher(text.substring(start, end));
    if (!matcher.matches()) {
      throw new IllegalArgumentException("The secrets key is not valid base64url.");
    }
    byte[] bytes;
    try {
      // Without the padding: the decoder takes only the exact number of `=`.
      bytes = Base64.getUrlDecoder().decode(matcher.group(1));
    } catch (IllegalArgumentException e) {
      throw new IllegalArgumentException("The secrets key is not valid base64url.");
    }
    if (bytes.length != KEY_BYTES) {
      throw new IllegalArgumentException("The secrets key must be 32 bytes.");
    }
    return bytes;
  }

  private static boolean isAroundKey(char c) {
    // Control characters and the space, then the other characters of JavaScript's `\s`.
    return c <= ' '
        || c == 0x00a0
        || c == 0x1680
        || (c >= 0x2000 && c <= 0x200a)
        || c == 0x2028
        || c == 0x2029
        || c == 0x202f
        || c == 0x205f
        || c == 0x3000
        || c == 0xfeff;
  }

  static String encodeKey(byte[] key) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(key);
  }

  static String keyId(byte[] key) {
    try {
      var digest = MessageDigest.getInstance("SHA-256").digest(key);
      return HexFormat.of().formatHex(digest, 0, 8);
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * Fails with NOT_FOUND when there is no file at all, before taking the key or the lock: taking
   * the lock would create the file's directory just to say that nothing is there.
   */
  private void requireFile(String name) throws IOException {
    if (readRoot() == null) {
      throw notFound(name);
    }
  }

  /**
   * Removes the temporary files a killed writer left. Called holding the lock; a failure is only
   * logged, being no reason to fail a write.
   */
  private void removeOldTemporaryFiles() {
    var name = file.getFileName().toString();
    // The wall clock, as the files' times are: the injected one only dates the secrets.
    var oldest = Instant.now().minus(TEMPORARY_MAX_AGE);
    try (var beside = Files.newDirectoryStream(file.toAbsolutePath().getParent())) {
      for (var other : beside) {
        var otherName = other.getFileName().toString();
        if (otherName.startsWith(name)
            && TEMPORARY_SUFFIX.matcher(otherName.substring(name.length())).matches()
            && Files.getLastModifiedTime(other).toInstant().isBefore(oldest)) {
          Files.deleteIfExists(other);
        }
      }
    } catch (IOException | DirectoryIteratorException e) {
      LOGGER.warn("Could not remove temporary files beside {}: {}", file, e.toString());
    }
  }

  private interface Mutation {
    void apply(ObjectNode root, String now);
  }

  private void write(Mutation mutation) throws IOException {
    var key = key();
    if (key == null) {
      throw LocalSecretException.locked();
    }
    var parent = file.toAbsolutePath().getParent();
    if (parent != null) {
      Files.createDirectories(parent);
    }
    SecretsLockFile.run(
        file.resolveSibling(file.getFileName() + ".lock"),
        lockFiles,
        hold -> {
          removeOldTemporaryFiles();
          var now =
              DateTimeFormatter.ISO_INSTANT.format(clock.instant().truncatedTo(ChronoUnit.SECONDS));
          var root = readRoot();
          if (root == null) {
            root = JsonNodeFactory.instance.objectNode();
            root.put("version", VERSION);
            root.put("keyId", keyId(key));
            root.put("keyCreated", now);
            root.set("secrets", JsonNodeFactory.instance.objectNode());
          } else if (!keyId(keyFor(root.path("keyId").asText()))
              .equals(root.path("keyId").asText())) {
            // A file with no secrets holds nothing the old key could decrypt, so it adopts the
            // current key rather than failing every save after a lost keychain item. Note
            // [An Empty File Adopts The Current Key] in the app's Node store does the same.
            if (!secretsOf(root).isEmpty()) {
              throw LocalSecretException.wrongKey();
            }
            root.put("keyId", keyId(key));
            root.put("keyCreated", now);
          }
          mutation.apply(root, now);
          // A name of its own: a writer that was taken over must not write into its successor's.
          var tmp = file.resolveSibling(file.getFileName() + "." + UUID.randomUUID() + ".tmp");
          try {
            Files.write(
                tmp,
                (MAPPER.writer(PRINTER).writeValueAsString(root) + "\n")
                    .getBytes(StandardCharsets.UTF_8));
            hold.check();
            try {
              Files.move(
                  tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException e) {
              hold.check();
              Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
            }
          } catch (IOException | RuntimeException e) {
            // Kept beside the failure, rather than in its place.
            try {
              Files.deleteIfExists(tmp);
            } catch (IOException cleanUp) {
              e.addSuppressed(cleanUp);
            }
            throw e;
          }
        });
  }

  /** Reads the file, or returns null when it does not exist. Refuses a newer version. */
  private ObjectNode readRoot() throws IOException {
    byte[] bytes;
    try {
      bytes = Files.readAllBytes(file);
    } catch (NoSuchFileException e) {
      return null;
    }
    JsonNode parsed;
    try {
      parsed = MAPPER.readTree(bytes);
    } catch (IOException e) {
      // Not the parser's message, and no cause: it quotes the file, which may hold anything (a
      // wrong ENSO_SECRETS_FILE).
      throw new IOException("The secrets file is not valid JSON: " + file);
    }
    if (!(parsed instanceof ObjectNode root)) {
      throw new IOException("The local secrets file is not a JSON object: " + file);
    }
    if (root.path("version").asInt(VERSION) > VERSION) {
      throw new LocalSecretException(
          LocalSecretException.Kind.NEWER_VERSION,
          "The local secrets file was written by a newer version of Enso: " + file);
    }
    return root;
  }

  private static ObjectNode secretsOf(ObjectNode root) {
    if (root.get("secrets") instanceof ObjectNode secrets) {
      return secrets;
    }
    return root.putObject("secrets");
  }

  private static LocalSecretException notFound(String name) {
    return new LocalSecretException(
        LocalSecretException.Kind.NOT_FOUND, "Cannot find secret: secret://" + name, name);
  }

  private ObjectNode encrypt(String name, String value) {
    try {
      var nonce = new byte[NONCE_BYTES];
      RANDOM.nextBytes(nonce);
      var cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(
          Cipher.ENCRYPT_MODE,
          new SecretKeySpec(key(), "AES"),
          new GCMParameterSpec(TAG_BITS, nonce));
      cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
      var body = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
      var entry = JsonNodeFactory.instance.objectNode();
      entry.put("nonce", Base64.getEncoder().encodeToString(nonce));
      entry.put("value", Base64.getEncoder().encodeToString(body));
      return entry;
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("Could not encrypt the secret.", e);
    }
  }

  private String decrypt(String name, String nonce, String value) {
    try {
      var cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(
          Cipher.DECRYPT_MODE,
          new SecretKeySpec(key(), "AES"),
          new GCMParameterSpec(TAG_BITS, Base64.getDecoder().decode(nonce)));
      cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
      var plain = cipher.doFinal(Base64.getDecoder().decode(value));
      return new String(plain, StandardCharsets.UTF_8);
    } catch (GeneralSecurityException | IllegalArgumentException e) {
      // A tag that does not verify is the usual case, but a malformed nonce or value lands here
      // too. Like the Node store, report every failure to decrypt as WRONG_KEY, so that using the
      // secret is an Enso_Secret_Error rather than a Java panic.
      throw LocalSecretException.wrongKey();
    }
  }
}
