package org.enso.compiler.test;

import org.enso.common.RuntimeOptions;
import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;

/**
 * {@link NamedFunctionTypesTest} with static type inference switched on: the inference passes see
 * labelled function types too, and must neither fail on them nor change the outcome.
 */
public class NamedFunctionTypesStaticAnalysisTest extends NamedFunctionTypesTest {
  @ClassRule
  public static final ContextUtils staticCtx =
      ContextUtils.newBuilder()
          .withModifiedContext(b -> b.option(RuntimeOptions.ENABLE_STATIC_ANALYSIS, "true"))
          .build();

  @Override
  protected ContextUtils ctx() {
    return staticCtx;
  }
}
