package org.enso.database_test_suite;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.PreparedStatement;

/**
 * Makes an open connection interrupt the running Enso code right after it has executed a chosen
 * statement, so that a test can stop an operation between two of its statements.
 *
 * <p>It is put between the wrapper that {@code JDBCProxy} returns and the driver's connection,
 * because the library offers no way to pass a connection in.
 */
public final class InterruptingConnection implements AutoCloseable {
  private final Connection wrapper;
  private final Field underlying;
  private final Connection original;

  private InterruptingConnection(Connection wrapper, Field underlying, Connection original) {
    this.wrapper = wrapper;
    this.underlying = underlying;
    this.original = original;
  }

  /**
   * @param wrapper the connection the library uses
   * @param sqlStart the start of the statement to interrupt after, for example {@code "DELETE"}. An
   *     upload to PostgreSQL inserts its rows with {@code COPY}, through the driver's own API, so
   *     for {@code "INSERT"} taking that API interrupts too.
   */
  public static InterruptingConnection install(Connection wrapper, String sqlStart)
      throws ReflectiveOperationException {
    var field = wrapper.getClass().getSuperclass().getDeclaredField("underlying");
    field.setAccessible(true);
    var original = (Connection) field.get(wrapper);
    var proxy =
        delegate(
            Connection.class,
            original,
            (name, args, result) -> {
              if (name.equals("prepareStatement") && ((String) args[0]).startsWith(sqlStart)) {
                return delegate(
                    PreparedStatement.class,
                    (PreparedStatement) result,
                    (statementMethod, statementArgs, statementResult) -> {
                      if (statementMethod.startsWith("execute")) {
                        GuestInterrupt.interrupt();
                      }
                      return statementResult;
                    });
              }
              if (name.equals("unwrap")
                  && sqlStart.equals("INSERT")
                  && ((Class<?>) args[0]).getName().equals("org.postgresql.PGConnection")) {
                GuestInterrupt.interrupt();
              }
              return result;
            });
    field.set(wrapper, proxy);
    return new InterruptingConnection(wrapper, field, original);
  }

  /** Puts the original connection back. */
  @Override
  public void close() throws ReflectiveOperationException {
    underlying.set(wrapper, original);
  }

  private interface AfterCall {
    Object apply(String method, Object[] args, Object result) throws ReflectiveOperationException;
  }

  private static <T> T delegate(Class<T> type, T target, AfterCall afterCall) {
    var proxy =
        Proxy.newProxyInstance(
            InterruptingConnection.class.getClassLoader(),
            new Class<?>[] {type},
            (self, method, args) -> {
              try {
                return afterCall.apply(method.getName(), args, method.invoke(target, args));
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
            });
    return type.cast(proxy);
  }
}
