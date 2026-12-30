package org.enso.interpreter.test;

import static org.junit.Assert.assertEquals;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.enso.common.LanguageInfo;
import org.graalvm.polyglot.Source;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** How GraalVM reads an Enso file from disk, through the language's {@code FileDetector}. */
public class FileDetectorTest {

  @Rule public final TemporaryFolder folder = new TemporaryFolder();

  @Test
  public void ensoFileHasTheEnsoMimeType() throws IOException {
    var file = folder.newFile("Main.enso");

    assertEquals(LanguageInfo.MIME_TYPE, Source.findMimeType(file));
    assertEquals(LanguageInfo.ID, Source.findLanguage(file));
  }

  @Test
  public void ensoFileIsReadAsUtf8() throws IOException {
    var code = "main = \"zażółć gęślą jaźń →\"\n";
    var file = folder.newFile("Main.enso");
    Files.writeString(file.toPath(), code, StandardCharsets.UTF_8);

    var source = Source.newBuilder(LanguageInfo.ID, file).build();

    assertEquals(code, source.getCharacters().toString());
  }
}
