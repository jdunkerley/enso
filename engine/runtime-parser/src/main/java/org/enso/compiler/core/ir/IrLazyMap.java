package org.enso.compiler.core.ir;

import java.io.IOException;
import java.util.AbstractMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.enso.persist.Persistance;
import org.enso.persist.Persistance.Reference;

final class IrLazyMap<K, V> extends AbstractMap<K, V> {
  private final Map<K, Entry<K, V>> delegate;

  @SuppressWarnings("unchecked")
  IrLazyMap(Persistance.Input in) throws IOException {
    var map = new LinkedHashMap<K, Entry<K, V>>();
    var n = in.readInt();
    for (var i = 0; i < n; i++) {
      var key = (K) in.readObject();
      var ref = (Reference<V>) in.readReference(Object.class);
      var en = new En<>(key, ref);
      map.put(key, en);
    }
    this.delegate = map;
  }

  @Override
  public Set<Entry<K, V>> entrySet() {
    return new LinkedHashSet<>(this.delegate.values());
  }

  @Override
  public V get(Object key) {
    var entry = this.delegate.get(key);
    return entry == null ? null : entry.getValue();
  }

  /**
   * Keeps the value of {@code key}, if there is one, from its first read on. The other values are
   * read again each time they are asked for. The value stays unread until it is asked for.
   */
  final void keepOnceRead(Object key) {
    if (delegate.get(key) instanceof En<K, V> en) {
      en.keep = true;
    }
  }

  private static final class En<K, V> implements Entry<K, V> {
    private final K key;
    private final Reference<V> ref;
    private volatile boolean keep;

    /** Guarded by {@code this}; {@code null} until read, and always when not {@link #keep}. */
    private V kept;

    En(K key, Reference<V> ref) {
      this.key = key;
      this.ref = ref;
    }

    @Override
    public K getKey() {
      return key;
    }

    @Override
    @SuppressWarnings("unchecked")
    public V getValue() {
      if (!keep) {
        return (V) ref.get(Object.class);
      }
      synchronized (this) {
        if (kept == null) {
          kept = (V) ref.get(Object.class);
        }
        return kept;
      }
    }

    @Override
    public V setValue(V value) {
      throw new UnsupportedOperationException();
    }

    @Override
    public int hashCode() {
      int hash = 7;
      hash = 29 * hash + Objects.hashCode(this.key);
      return hash;
    }

    @Override
    public boolean equals(Object obj) {
      if (this == obj) {
        return true;
      }
      if (obj instanceof En<?, ?> other) {
        return Objects.equals(this.key, other.key);
      }
      return false;
    }
  }
}
