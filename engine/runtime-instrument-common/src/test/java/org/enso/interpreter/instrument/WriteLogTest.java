package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.enso.interpreter.runtime.state.WriteLog;
import org.junit.Before;
import org.junit.Test;

/** Note [What A Stopped Node Has Written] in {@code WriteLog}. */
public class WriteLogTest {
  private final WriteLog log = new WriteLog();

  @Before
  public void startNode() {
    log.nodeStarts();
  }

  @Test
  public void whoDoesNotAskDoesNotWrite() {
    assertFalse(log.hasAsked());
    assertEquals(false, log.hasWritten());
  }

  @Test
  public void whoIsNotAllowedToHasWrittenNothing() {
    log.asked(false);
    assertTrue(log.hasAsked());
    assertEquals(false, log.hasWritten());
  }

  @Test
  public void ofWhoIsAllowedToNothingIsKnown() {
    log.asked(true);
    assertTrue(log.hasAsked());
    assertNull(log.hasWritten());
  }

  @Test
  public void anUndoneWriteIsNone() {
    log.enterRegion(true);
    log.asked(true);
    log.undone();
    log.exitRegion(false);
    assertTrue(log.hasAsked());
    assertEquals(false, log.hasWritten());
  }

  @Test
  public void aWriteThatIsNotUndoneIsUnknown() {
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(false);
    assertNull(log.hasWritten());
  }

  @Test
  public void aWriteThatIsFinalCannotBeUndone() {
    log.enterRegion(true);
    log.asked(true);
    log.finalStep();
    log.undone();
    log.exitRegion(false);
    assertNull(log.hasWritten());
  }

  @Test
  public void aWriteThatGotToItsEndStays() {
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(true);
    // also if another one comes after it, and is undone
    log.enterRegion(true);
    log.asked(true);
    log.undone();
    log.exitRegion(false);
    assertEquals(true, log.hasWritten());
  }

  @Test
  public void aRegionInsideIsUndoneWithTheOuterOneOnlyIfItSaysSo() {
    log.enterRegion(true);
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(false);
    log.exitRegion(false);
    assertNull(log.hasWritten());

    log.nodeStarts();
    log.enterRegion(true);
    log.enterRegion(true);
    log.asked(true);
    log.undone();
    log.exitRegion(false);
    log.exitRegion(false);
    assertEquals(false, log.hasWritten());
  }

  @Test
  public void oneRegionInsideThatIsNotUndoneIsEnough() {
    log.enterRegion(true);
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(false);
    log.enterRegion(true);
    log.asked(true);
    log.undone();
    log.exitRegion(false);
    log.exitRegion(false);
    assertNull(log.hasWritten());
  }

  // a dry run enables the context for the place it writes to
  @Test
  public void aDryRunWritesNothingButIsOfANodeThatWrites() {
    log.enterRegion(false);
    log.asked(false);
    log.asked(true);
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(true);
    log.exitRegion(true);
    assertTrue(log.hasAsked());
    assertEquals(false, log.hasWritten());
  }

  @Test
  public void whatIsUnseenDoesNotCount() {
    log.enterUnseenRegion();
    log.asked(true);
    log.enterRegion(true);
    log.asked(true);
    log.exitRegion(true);
    log.exitRegion(true);
    assertFalse(log.hasAsked());
    assertEquals(false, log.hasWritten());

    log.asked(true);
    assertNull(log.hasWritten());
  }

  @Test
  public void theNextNodeStartsAnew() {
    log.enterRegion(true);
    log.asked(true);
    log.nodeStarts();
    assertFalse(log.hasAsked());
    assertEquals(false, log.hasWritten());
  }
}
