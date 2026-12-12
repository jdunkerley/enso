package org.enso.interpreter.service;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;

/**
 * The cached values of the hosts of a selection a run replays, held strongly until the run ends.
 * The cache keeps its values behind soft references; without this, a host value collected between
 * the replay decision and the run's own cache read would make that host run again and count part of
 * the calls (Note [A Stored Sample Is Replayed Whole Or Not At All] in CallSamplesOfRun).
 */
public final class PinnedHosts {
  private List<Object> values;

  private PinnedHosts(List<Object> values) {
    this.values = values;
  }

  /**
   * Reads and holds the values of some hosts.
   *
   * @param hosts the hosts
   * @param cached reads a host's cached value, or {@code null}
   * @return the held values
   */
  public static PinnedHosts of(Collection<UUID> hosts, Function<UUID, Object> cached) {
    var values = new ArrayList<Object>(hosts.size());
    for (var host : hosts) {
      values.add(cached.apply(host));
    }
    return new PinnedHosts(values);
  }

  /**
   * @return whether every host had a cached value when it was read
   */
  public boolean allPresent() {
    var held = values;
    return held != null && held.stream().allMatch(v -> v != null);
  }

  /** Lets the values go: the run has ended. */
  public void release() {
    values = null;
  }
}
