package org.enso.persist;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

/** The version stamp of a pool: which registrations make streams incompatible. */
public class PerMapTest {
  private record A() {}

  private record B() {}

  private record C() {}

  private record D() {}

  private static final Persistance<A> P_A = new Empty<>(A.class, 10);
  private static final Persistance<B> P_B = new Empty<>(B.class, 20);
  private static final Persistance<C> P_C = new Empty<>(C.class, 30);

  @Test
  public void stampDoesNotDependOnTheOrderOfRegistration() {
    var expected = stamp(P_A, P_B, P_C);
    assertEquals(expected, stamp(P_A, P_C, P_B));
    assertEquals(expected, stamp(P_B, P_A, P_C));
    assertEquals(expected, stamp(P_B, P_C, P_A));
    assertEquals(expected, stamp(P_C, P_A, P_B));
    assertEquals(expected, stamp(P_C, P_B, P_A));
  }

  @Test
  public void streamIsReadableByAPoolRegisteredInAnotherOrder() throws Exception {
    var written = new Pool(P_A, P_B, P_C).write(new B());
    assertEquals(new B(), new Pool(P_C, P_B, P_A).read(written).get(B.class));
  }

  @Test
  public void stampNoticesAnAddedClass() {
    assertNotEquals(stamp(P_A, P_B), stamp(P_A, P_B, P_C));
  }

  @Test
  public void stampNoticesARemovedClass() {
    assertNotEquals(stamp(P_A, P_B, P_C), stamp(P_A, P_C));
  }

  @Test
  public void stampNoticesARenumberedClass() {
    var expected = stamp(P_A, P_B, P_C);
    assertNotEquals(expected, stamp(P_A, new Empty<>(B.class, 21), P_C));
    // even when that changes its place among the ids
    assertNotEquals(expected, stamp(P_A, new Empty<>(B.class, 40), P_C));
  }

  /** The id stands for the format: see the constructor of {@link Persistance}. */
  @Test
  public void stampIgnoresTheClassBehindAnId() {
    assertEquals(stamp(P_A, P_B), stamp(P_A, new Empty<>(D.class, P_B.id)));
  }

  @Test
  public void anIdCanBeRegisteredOnlyOnce() {
    assertThrows(IllegalStateException.class, () -> stamp(P_A, P_B, new Empty<>(D.class, P_A.id)));
  }

  @Test
  public void aClassCanBeRegisteredOnlyOnce() {
    assertThrows(IllegalStateException.class, () -> stamp(P_A, P_B, new Empty<>(A.class, 40)));
  }

  private static int stamp(Persistance<?>... all) {
    return new PerMap(all).versionStamp;
  }

  private static final class Pool extends Persistance.Pool {
    private Pool(Persistance<?>... all) {
      super("PerMapTest", all);
    }
  }

  /** Persistance of a record without components. */
  private static final class Empty<T> extends Persistance<T> {
    private Empty(Class<T> clazz, int id) {
      super(clazz, false, id);
    }

    @Override
    protected void writeObject(T obj, Output out) {}

    @Override
    protected T readObject(Input in) {
      try {
        return clazz.getDeclaredConstructor().newInstance();
      } catch (ReflectiveOperationException e) {
        throw new IllegalStateException(e);
      }
    }
  }
}
