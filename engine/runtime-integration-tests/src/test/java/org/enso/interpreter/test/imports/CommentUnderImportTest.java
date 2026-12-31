package org.enso.interpreter.test.imports;

import static org.junit.Assert.assertEquals;

import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;
import org.junit.Test;

/** How far a comment is indented means nothing below an import (#1180). */
public class CommentUnderImportTest {
  @ClassRule public static final ContextUtils ctxRule = ContextUtils.createDefault();

  @Test
  public void theImportsStillWork() {
    var main =
        ctxRule.evalModule(
            """
            from Standard.Base import all
                ## Indented comment
            polyglot java import java.lang.Long
                # Another one

            main = [Long.MAX_VALUE].length
            """);

    assertEquals(1, main.asInt());
  }
}
