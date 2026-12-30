package org.enso.interpreter.util;

import com.oracle.truffle.api.TruffleFile;
import java.nio.charset.Charset;
import org.enso.common.LanguageInfo;

/** A detector for finding a {@link TruffleFile file's} MIME type and encoding. */
public final class FileDetector implements TruffleFile.FileTypeDetector {

  /**
   * Finds the MIME type for a given {@link TruffleFile}.
   *
   * @param file the {@link TruffleFile file} to find a MIME type for
   * @return the MIME type or {@code null} if the MIME type is not recognized
   */
  @Override
  public String findMimeType(TruffleFile file) {
    String name = file.getName();
    if (name != null && name.endsWith(LanguageInfo.FILE_EXTENSION)) {
      return LanguageInfo.MIME_TYPE;
    }
    return null;
  }

  /**
   * Enso files declare no encoding and are not guessed at.
   *
   * @return {@code null}, so that the file is read as UTF-8
   */
  @Override
  public Charset findEncoding(TruffleFile file) {
    return null;
  }
}
