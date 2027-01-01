package org.enso.base.file_system;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class FileUtilsTest {
  @Rule public final TemporaryFolder folder = new TemporaryFolder();

  private Path newFile;
  private Path target;
  private Path backup;

  @Before
  public void setUp() {
    var root = folder.getRoot().toPath();
    newFile = root.resolve("f.new");
    target = root.resolve("f");
    backup = root.resolve("f.bak");
  }

  @Test
  public void replacesAndKeepsABackup() throws IOException {
    Files.writeString(newFile, "new");
    Files.writeString(target, "old");
    Files.writeString(backup, "older");
    File_Utils.replaceKeepingBackup(newFile, target, backup);
    assertEquals("new", Files.readString(target));
    assertEquals("old", Files.readString(backup));
    assertFalse(Files.exists(newFile));
  }

  @Test
  public void leavesTheOldBackupWhenThereIsNothingToReplace() throws IOException {
    Files.writeString(newFile, "new");
    Files.writeString(backup, "older");
    File_Utils.replaceKeepingBackup(newFile, target, backup);
    assertEquals("new", Files.readString(target));
    assertEquals("older", Files.readString(backup));
  }

  @Test
  public void putsTheTargetBackWhenTheNewFileCannotBeMoved() throws IOException {
    Files.writeString(target, "old");
    assertThrows(
        NoSuchFileException.class, () -> File_Utils.replaceKeepingBackup(newFile, target, backup));
    assertEquals("old", Files.readString(target));
    assertFalse(Files.exists(backup));
  }
}
