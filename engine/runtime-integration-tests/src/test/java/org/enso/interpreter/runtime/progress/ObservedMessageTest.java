package org.enso.interpreter.runtime.progress;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.lang.System.Logger.Level;
import java.lang.ref.WeakReference;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import org.enso.logger.ObservedMessage;
import org.junit.Test;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class ObservedMessageTest {
  @Test
  public void observerIsGoneOnceItIsClosed() throws Exception {
    var slf4j = LoggerFactory.getLogger("my.test.logger");
    var count = new AtomicInteger();
    var observer = new WeakReference<>(observeOnce(slf4j, count));
    slf4j.error("Nobody observes this");
    assertEquals("Only what was logged before it was closed", 1, count.get());
    for (var i = 0; i < 50 && observer.get() != null; i++) {
      System.gc();
      Thread.sleep(20);
    }
    assertNull("The logger does not hold the observer", observer.get());
  }

  private static Consumer<ObservedMessage> observeOnce(Logger logger, AtomicInteger count)
      throws Exception {
    Consumer<ObservedMessage> observer = message -> count.incrementAndGet();
    try (var handle = ObservedMessage.observe(logger, observer)) {
      logger.error("Observed");
    }
    return observer;
  }

  @Test
  public void observeAlsoWhatHappensInSystemLogger() throws Exception {
    var slf4j = LoggerFactory.getLogger("my.test.logger");
    var logger = System.getLogger(slf4j.getName());
    var arr =
        ObservedMessage.collect(
            slf4j,
            () -> {
              logger.log(Level.ERROR, "OK");
            });
    assertEquals("One message", 1, arr.size());
  }

  @Test
  public void messageWithoutAnyArgumentsInSystemLogger() throws Exception {
    var slf4j = LoggerFactory.getLogger("my.test.logger");
    var logger = System.getLogger(slf4j.getName());
    var msg = "strange / message with {} various elements";
    var arr =
        ObservedMessage.collect(
            slf4j,
            () -> {
              logger.log(Level.WARNING, msg, (Object[]) null);
            });
    assertEquals("One message", 1, arr.size());
    assertEquals("The right message", msg, arr.get(0).getFormattedMessage());
  }

  @Test
  public void messageWithWrongArgsInSystemLogger() throws Exception {
    var slf4j = LoggerFactory.getLogger("my.test.logger");
    var logger = System.getLogger(slf4j.getName());
    var msg = "strange / message with {0:number} various elements";
    var arr =
        ObservedMessage.collect(
            slf4j,
            () -> {
              logger.log(Level.INFO, msg, "not a number");
            });
    assertEquals("Just a single message", 1, arr.size());
    assertEquals("The original message is logged", msg, arr.get(0).getFormattedMessage());
    assertEquals("With its level", org.slf4j.event.Level.INFO, arr.get(0).getLevel());
  }
}
