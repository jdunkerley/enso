package org.enso.ydoc.polyfill.web;

import io.helidon.common.Size;
import io.helidon.common.buffers.BufferData;
import io.helidon.http.DirectHandler;
import io.helidon.http.HeaderNames;
import io.helidon.http.Headers;
import io.helidon.http.HttpPrologue;
import io.helidon.http.Method;
import io.helidon.http.RequestException;
import io.helidon.http.Status;
import io.helidon.webclient.websocket.WsClient;
import io.helidon.webclient.websocket.WsClientProtocolConfig;
import io.helidon.webserver.WebServer;
import io.helidon.webserver.http.HttpRouting;
import io.helidon.webserver.http1.Http1Config;
import io.helidon.webserver.http1.Http1ConnectionSelector;
import io.helidon.webserver.websocket.WsConfig;
import io.helidon.webserver.websocket.WsRouting;
import io.helidon.webserver.websocket.WsUpgrader;
import io.helidon.websocket.WsCloseCodes;
import io.helidon.websocket.WsListener;
import io.helidon.websocket.WsSession;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import org.enso.ydoc.polyfill.Arguments;
import org.graalvm.polyglot.Value;
import org.graalvm.polyglot.io.ByteSequence;
import org.graalvm.polyglot.proxy.ProxyExecutable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Implements the WebSocket and WebSocketServer interfaces of the <a
 * href="https://www.npmjs.com/package/ws">ws</a> NPM package.
 */
final class WebSocket implements ProxyExecutable {

  private static final Logger log = LoggerFactory.getLogger(WebSocket.class);

  private static final String NEW_WEB_SOCKET = "new-web-socket";
  private static final String NEW_WEB_SOCKET_CONNECTION = "new-web-socket-connection";
  private static final String WEB_SOCKET_SEND_TEXT = "web-socket-send-text";
  private static final String WEB_SOCKET_SEND_BINARY = "web-socket-send-binary";
  private static final String WEB_SOCKET_CLOSE = "web-socket-close";
  private static final String WEB_SOCKET_PING = "web-socket-ping";
  private static final String WEB_SOCKET_PONG = "web-socket-pong";
  private static final String WEB_SOCKET_TERMINATE = "web-socket-terminate";
  private static final String NEW_WEB_SOCKET_SERVER = "new-web-socket-server";
  private static final String WEB_SOCKET_SERVER_START = "web-socket-server-start";

  private static final String SOCKET_CLOSED_REASON = "Socket closed";
  private static final String WEBSOCKET_JS = "websocket.js";

  // `ws` accepts up to 100 MiB (`maxPayload`); Helidon's client stops at 1 MiB unless told.
  private static final Size MAX_CLIENT_FRAME = Size.create(100, Size.Unit.MIB);

  private final ScheduledExecutorService executor;

  WebSocket(ScheduledExecutorService executor) {
    this.executor = executor;
  }

  final void initialize(Function<java.net.URL, Value> eval) {
    var fn = eval.apply(getClass().getResource(WEBSOCKET_JS));
    fn.execute(this);
  }

  @Override
  public Object execute(Value... arguments) {
    var command = arguments[0].asString();

    log.debug(Arguments.toString(arguments));

    return switch (command) {
      case NEW_WEB_SOCKET -> {
        var urlString = arguments[1].asString();
        var protocols = arguments[2].as(String[].class);
        var handleOpen = arguments[3];
        var handleClose = arguments[4];
        var handleError = arguments[5];
        var handleMessage = arguments[6];
        var handlePing = arguments[7];
        var handlePong = arguments[8];
        var handleUpgrade = arguments[9];
        var connection =
            new WebSocketConnection(
                executor,
                handleOpen,
                handleClose,
                handleError,
                handleMessage,
                handlePing,
                handlePong,
                handleUpgrade);

        URI uri;
        try {
          uri = new URI(urlString);
        } catch (URISyntaxException ex) {
          throw new IllegalStateException("Illegal URL", ex);
        }

        var protocolConfig = WsClientProtocolConfig.builder().maxFrameSize(MAX_CLIENT_FRAME);
        if (protocols != null) {
          protocolConfig.subProtocols(List.of(protocols));
        }

        var wsClient = WsClient.builder().protocolConfig(protocolConfig.build()).build();
        try {
          wsClient.connect(uri, connection);
        } catch (UncheckedIOException ex) {
          throw new UncheckedIOException("Cannot connect to " + urlString, ex.getCause());
        }
        yield connection;
      }

      case NEW_WEB_SOCKET_CONNECTION -> {
        var handleOpen = arguments[1];
        var handleClose = arguments[2];
        var handleError = arguments[3];
        var handleMessage = arguments[4];
        var handlePing = arguments[5];
        var handlePong = arguments[6];
        var handleUpgrade = arguments[7];

        yield new WebSocketConnection(
            executor,
            handleOpen,
            handleClose,
            handleError,
            handleMessage,
            handlePing,
            handlePong,
            handleUpgrade);
      }

      case NEW_WEB_SOCKET_SERVER -> {
        var host = arguments[1].asString();
        var port = arguments[2].asInt();
        var handleConnect = arguments[3];
        var handleVerify = arguments.length > 4 && !arguments[4].isNull() ? arguments[4] : null;

        var webSocketRouting =
            WsRouting.builder()
                .endpoint(
                    "*",
                    () -> {
                      var connectionFuture =
                          executor.submit(
                              () -> {
                                var value = handleConnect.execute();
                                return value.as(WebSocketConnection.class);
                              });
                      for (; ; ) {
                        WebSocketConnection connection;
                        try {
                          log.trace("Waiting for connection");
                          connection = connectionFuture.get();
                          connection.verifier = handleVerify;
                        } catch (InterruptedException e) {
                          log.debug("Interrupted", e);
                          continue;
                        } catch (ExecutionException e) {
                          log.error("Connection error", e);
                          throw new RuntimeException(e);
                        }
                        dropPendingInterrupt();
                        return connection;
                      }
                    });

        var httpRouting = HttpRouting.builder().route(Method.GET, "_health", () -> "OK");

        var http1 =
            Http1ConnectionSelector.builder()
                .config(Http1Config.create())
                .addUpgrader(new AnyOriginUpgrader())
                .build();

        yield WebServer.builder()
            .host(host)
            .port(port)
            .addConnectionSelector(http1)
            .addRouting(webSocketRouting)
            .routing(httpRouting)
            .build();
      }

      case WEB_SOCKET_SERVER_START -> {
        var webServer = arguments[1].as(WebServer.class);

        yield webServer.start();
      }

      case WEB_SOCKET_SEND_TEXT -> {
        var connection = arguments[1].as(WebSocketConnection.class);
        var data = arguments[2].asString();

        yield connection.getSession().send(data, true);
      }

      case WEB_SOCKET_SEND_BINARY -> {
        var connection = arguments[1].as(WebSocketConnection.class);
        var byteSequence = arguments[2].as(ByteSequence.class);
        var byteOffset = arguments[3].asInt();
        var byteLength = arguments[4].asInt();

        var byteArray = byteSequence.subSequence(byteOffset, byteOffset + byteLength).toByteArray();

        var session =
            Objects.requireNonNull(
                connection.getSession(), "No session for connection " + connection);

        yield session.send(BufferData.create(byteArray), true);
      }

      case WEB_SOCKET_TERMINATE -> {
        var connection = arguments[1].as(WebSocketConnection.class);

        var session = connection.getSession();
        if (session != null) {
          try {
            session.terminate();
            // Helidon does not always report a close for a socket torn down locally (it did not
            // when the peer's close raced the terminate, #494), and `ws` emits `close` from
            // `terminate()`. `onClose` dedups against Helidon's own report.
            connection.onClose(session, WsCloseCodes.CLOSED_ABNORMALLY, SOCKET_CLOSED_REASON);
          } catch (IllegalStateException | UncheckedIOException socketClosed) {
            // The peer already closed the socket (#409). Like `WebSocket.close()` in browsers and
            // Node, closing a closed socket must not throw.
            connection.onClose(session, WsCloseCodes.CLOSED_ABNORMALLY, SOCKET_CLOSED_REASON);
          }
        }

        yield null;
      }

      case WEB_SOCKET_CLOSE -> {
        var connection = arguments[1].as(WebSocketConnection.class);
        var code = arguments[2].asInt();
        var reasonArgument = arguments[3].asString();

        var session = connection.getSession();
        if (session != null) {
          var reason = reasonArgument == null ? "Close" : reasonArgument;
          try {
            session.close(code, reason);
          } catch (IllegalStateException | UncheckedIOException socketClosed) {
            connection.onClose(session, WsCloseCodes.CLOSED_ABNORMALLY, SOCKET_CLOSED_REASON);
          }
        }

        yield null;
      }

      case WEB_SOCKET_PING -> {
        var connection = arguments[1].as(WebSocketConnection.class);
        var byteSequence = arguments[2].as(ByteSequence.class);
        var byteOffset = arguments[3].asInt();
        var byteLength = arguments[4].asInt();

        var byteArray = byteSequence.subSequence(byteOffset, byteOffset + byteLength).toByteArray();

        yield connection.getSession().ping(BufferData.create(byteArray));
      }

      case WEB_SOCKET_PONG -> {
        var connection = arguments[1].as(WebSocketConnection.class);
        var byteSequence = arguments[2].as(ByteSequence.class);
        var byteOffset = arguments[3].asInt();
        var byteLength = arguments[4].asInt();

        var byteArray = byteSequence.subSequence(byteOffset, byteOffset + byteLength).toByteArray();

        yield connection.getSession().pong(BufferData.create(byteArray));
      }

      default -> throw new IllegalStateException(command);
    };
  }

  /*
   * Called on a Helidon socket thread once a wait for the JS executor has its answer. `Future.get`
   * notices an interrupt only if it has to wait, and one still pending would lose the connection:
   * Helidon's socket is an interruptible channel, closed by the next read or write of an interrupted
   * thread.
   */
  private static void dropPendingInterrupt() {
    Thread.interrupted();
  }

  /**
   * Like {@code ws}, upgrades whatever the {@code Origin}: refusing is {@code verifyClient}'s job.
   * Helidon's own upgrader answers 403 unless the {@code Origin} matches the {@code Host}.
   */
  private static final class AnyOriginUpgrader extends WsUpgrader {
    AnyOriginUpgrader() {
      super(WsConfig.create());
    }

    @Override
    protected void validateOrigin(Headers headers, String origin) {}
  }

  private static final class WebSocketConnection implements WsListener {
    private final ScheduledExecutorService executor;
    private final Value handleOpen;
    private final Value handleClose;
    private final Value handleError;
    private final Value handleMessage;
    private final Value handlePing;
    private final Value handlePong;
    private final Value handleUpgrade;

    // Written by Helidon's thread in `onOpen`, read by the executor's.
    private volatile WsSession session;
    // The server's `verifyClient`, if any; set before Helidon calls `onHttpUpgrade`.
    private volatile Value verifier;
    private final List<byte[]> fragments = new ArrayList<>();
    private final StringBuilder textFragments = new StringBuilder();
    private final AtomicBoolean closeDispatched = new AtomicBoolean();

    private WebSocketConnection(
        ScheduledExecutorService executor,
        Value handleOpen,
        Value handleClose,
        Value handleError,
        Value handleMessage,
        Value handlePing,
        Value handlePong,
        Value handleUpgrade) {
      this.executor = executor;
      this.handleOpen = handleOpen;
      this.handleClose = handleClose;
      this.handleError = handleError;
      this.handleMessage = handleMessage;
      this.handlePing = handlePing;
      this.handlePong = handlePong;
      this.handleUpgrade = handleUpgrade;
    }

    public WsSession getSession() {
      return session;
    }

    /*
     * Callbacks
     */
    @Override
    public void onMessage(WsSession session, BufferData buffer, boolean last) {
      log.debug("onMessage\n{}", buffer.debugDataHex(true));
      var rawBytes = buffer.readBytes();

      if (!last) {
        fragments.add(rawBytes);
        return;
      }

      final byte[] messageBytes;
      if (fragments.isEmpty()) {
        messageBytes = rawBytes;
      } else {
        fragments.add(rawBytes);
        var totalLength = 0;
        for (var fragment : fragments) {
          totalLength += fragment.length;
        }
        messageBytes = new byte[totalLength];
        var offset = 0;
        for (var fragment : fragments) {
          System.arraycopy(fragment, 0, messageBytes, offset, fragment.length);
          offset += fragment.length;
        }
        log.debug("Reassembled {} fragments into {} bytes", fragments.size(), totalLength);
        fragments.clear();
      }

      // Passing byte sequence to JS requires `HostAccess.allowBufferAccess()`
      var bytes = ByteSequence.create(messageBytes);
      handleCallback(() -> handleMessage.executeVoid(bytes));
    }

    @Override
    public void onMessage(WsSession session, String text, boolean last) {
      log.debug("onMessage [{}]", text);

      // As with binary messages, JS gets the whole message, not its frames. Helidon decodes each
      // frame on its own, so a character split between two frames is already lost here.
      textFragments.append(text);
      if (!last) {
        return;
      }
      var message = textFragments.toString();
      textFragments.setLength(0);
      handleCallback(() -> handleMessage.executeVoid(message));
    }

    @Override
    public void onPing(WsSession session, BufferData buffer) {
      log.debug("onPing [{}]", buffer);

      var bytes = ByteSequence.create(buffer.readBytes());
      handleCallback(() -> handlePing.executeVoid(bytes));
    }

    @Override
    public void onPong(WsSession session, BufferData buffer) {
      log.debug("onPong [{}]", buffer);

      var bytes = ByteSequence.create(buffer.readBytes());
      handleCallback(() -> handlePong.executeVoid(bytes));
    }

    @Override
    public void onOpen(WsSession session) {
      log.debug("onOpen [this={}, session={}]", this, session);

      this.session = session;
      handleCallback(() -> handleOpen.executeVoid());
    }

    @Override
    public void onClose(WsSession session, int status, String reason) {
      log.debug(
          "onClose [this={}, session={}, status={}, reason={}]", this, session, status, reason);

      // Helidon reports the close, and `close()` on a socket that is already closed reports it
      // too; JS must see one `close` event.
      if (closeDispatched.compareAndSet(false, true)) {
        handleCallback(() -> handleClose.executeVoid(status, reason));
      }
    }

    @Override
    public void onError(WsSession session, Throwable t) {
      log.error("onError [this={}, session={}]", this, session, t);

      try {
        session.close(WsCloseCodes.CLOSED_ABNORMALLY, SOCKET_CLOSED_REASON);
      } catch (IllegalStateException | UncheckedIOException socketClosed) {
        log.debug("Socket already closed in onError", socketClosed);
      }

      handleCallback(() -> handleError.executeVoid(t.getMessage()));
    }

    @Override
    public Optional<Headers> onHttpUpgrade(HttpPrologue prologue, Headers headers) {
      log.debug("onHttpUpgrade [{}]", prologue);

      // Note [The Engine-Hosted Listener Refuses Before The Upgrade]
      refuseIfNotVerified(prologue, headers);
      var url = new URL(prologue);
      handleCallback(() -> handleUpgrade.executeVoid(url));

      return Optional.empty();
    }

    /*
     * Note [The Engine-Hosted Listener Refuses Before The Upgrade]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * `ws`'s `verifyClient` lets the Node ydoc host refuse a handshake with a status before the
     * upgrade (#605: a foreign `Origin`, 403; #608: an unknown document, 404). The server's
     * `verifyClient(url, origin)` (`url` as `onconnect` gets it, `origin` null when absent) plays
     * that part here. It runs on the JS executor, as every JS callback does, while Helidon's
     * thread waits for it.
     *
     * Its contract differs from `ws`'s, which takes a boolean: only `undefined` or `null` accepts.
     * `{status, reason}` refuses with that status (`reason` optional), thrown as a
     * `RequestException`, which Helidon answers instead of `101`. Anything else refuses with 500:
     * `true` and `false` alike, any value without a numeric `status`, and a `verifyClient` that
     * throws. A check that cannot run, or answers in a form it does not understand, must not let
     * the socket in.
     */
    private void refuseIfNotVerified(HttpPrologue prologue, Headers headers) {
      var verify = verifier;
      if (verify == null) {
        return;
      }
      var url = new URL(prologue);
      var origin = headers.first(HeaderNames.ORIGIN).orElse(null);
      int status;
      String reason;
      try {
        var refusal =
            executor
                .submit(
                    () -> {
                      var result = verify.execute(url, origin);
                      if (result.isNull()) {
                        return null;
                      }
                      return new Object[] {
                        result.getMember("status").asInt(),
                        result.hasMember("reason") && !result.getMember("reason").isNull()
                            ? result.getMember("reason").asString()
                            : "Refused"
                      };
                    })
                .get();
        dropPendingInterrupt();
        if (refusal == null) {
          return;
        }
        status = (Integer) refusal[0];
        reason = (String) refusal[1];
      } catch (ExecutionException | RuntimeException e) {
        log.error("verifyClient failed; refusing the handshake", e);
        status = Status.INTERNAL_SERVER_ERROR_500.code();
        reason = "Internal error";
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        status = Status.INTERNAL_SERVER_ERROR_500.code();
        reason = "Interrupted";
      }
      throw RequestException.builder()
          .type(
              status == Status.BAD_REQUEST_400.code()
                  ? DirectHandler.EventType.BAD_REQUEST
                  : DirectHandler.EventType.OTHER)
          .status(Status.create(status))
          .message(reason)
          .build();
    }

    private void handleCallback(Runnable code) {
      executor.execute(code);
    }
  }
}
