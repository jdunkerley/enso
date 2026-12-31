package org.enso.interpreter.instrument;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.UUID;
import org.junit.Test;
import scala.Option;
import scala.collection.immutable.Set;
import scala.collection.immutable.Set$;

/** A stored sample is current only while everything it rests on is as it was. */
public class SampleBasisTest {
  private final UUID host = UUID.randomUUID();
  private final UUID other = UUID.randomUUID();
  private final RuntimeCacheImpl cache = new RuntimeCacheImpl();
  private final SampleBasis basis = basisOf(cache, Option.apply("design"));

  private static Set<UUID> ids(UUID... ids) {
    Set<UUID> set = Set$.MODULE$.empty();
    for (var id : ids) {
      set = set.$plus(id);
    }
    return set;
  }

  private SampleBasis basisOf(RuntimeCache cache, Option<String> environment) {
    var invalidations = cache.runQuery(null, c -> c.invalidations());
    return new SampleBasis(cache, invalidations, environment, ids(host));
  }

  @Test
  public void itHoldsWhileNothingChanges() {
    cache.remove(other);
    assertTrue(basis.holds(cache, "design", ids(host)));
  }

  @Test
  public void itEndsWithTheInvalidationOfAHost() {
    cache.remove(host);
    assertFalse(basis.holds(cache, "design", ids(host)));
  }

  // the frame of a function that was left and entered again
  @Test
  public void itIsNotComparedWithTheCountOfAnotherCache() {
    for (var i = 0; i < 5; i++) {
      cache.remove(host);
    }
    var late = basisOf(cache, Option.apply("design"));
    var entered = new RuntimeCacheImpl();
    entered.remove(host);
    assertTrue(late.holds(cache, "design", ids(host)));
    assertFalse(late.holds(entered, "design", ids(host)));
  }

  @Test
  public void itEndsWhenTheHostsAreOthers() {
    assertFalse(basis.holds(cache, "design", ids(other)));
    assertFalse(basis.holds(cache, "design", ids(host, other)));
    assertFalse(basis.holds(cache, "design", ids()));
  }

  @Test
  public void itEndsInAnotherExecutionEnvironment() {
    assertFalse(basis.holds(cache, "live", ids(host)));
  }

  @Test
  public void itNeverHoldsWithoutOneEnvironment() {
    assertFalse(basisOf(cache, Option.empty()).holds(cache, "design", ids(host)));
  }
}
