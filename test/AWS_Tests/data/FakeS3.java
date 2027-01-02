import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;

/**
 * Enough of S3 to see what is asked of it, for {@code S3_Copy_Spec}: every bucket and object
 * exists, and each write is added to the file that the first argument names. Prints its port, and
 * runs until its input is closed.
 */
public class FakeS3 {
  private static final String COPIED = "<CopyObjectResult><ETag>\"0\"</ETag></CopyObjectResult>";
  private static final String LISTING =
      "<ListBucketResult><IsTruncated>false</IsTruncated>"
          + "<Contents><Key>source.txt</Key></Contents></ListBucketResult>";

  public static void main(String[] args) throws IOException {
    var log = Path.of(args[0]);
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        exchange -> {
          var method = exchange.getRequestMethod();
          var source = exchange.getRequestHeaders().getFirst("x-amz-copy-source");
          exchange.getRequestBody().readAllBytes();
          if (method.equals("PUT") || method.equals("DELETE")) {
            var path = exchange.getRequestURI().getPath();
            var line = method + " " + path + (source == null ? "" : " from " + source) + "\n";
            Files.writeString(log, line, StandardOpenOption.APPEND);
          }
          var query = exchange.getRequestURI().getQuery();
          var isListing = query != null && query.contains("list-type=2");
          var answer = source != null ? COPIED : isListing ? LISTING : "";
          var body = answer.getBytes(StandardCharsets.UTF_8);
          var status = method.equals("DELETE") ? 204 : 200;
          exchange.getResponseHeaders().add("x-amz-bucket-region", "us-east-1");
          exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
          exchange.getResponseBody().write(body);
          exchange.close();
        });
    server.start();
    System.out.println(server.getAddress().getPort());
    System.in.readAllBytes();
    server.stop(0);
  }
}
