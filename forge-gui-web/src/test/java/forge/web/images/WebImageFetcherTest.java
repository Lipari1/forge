package forge.web.images;

import com.sun.net.httpserver.HttpServer;
import forge.localinstance.properties.ForgeConstants;
import forge.web.WebTestSupport;
import org.testng.Assert;
import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.BeforeMethod;
import org.testng.annotations.Test;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** A picture that fails for a passing reason arrives later, because a browser asks for it only once. */
public class WebImageFetcherTest {
    private final AtomicInteger asked = new AtomicInteger();
    private HttpServer server;
    private Path dir;
    private WebImageFetcher fetcher;
    /** The status of the first answers. Later answers hold a picture. */
    private volatile int[] refusals = {};

    @BeforeClass
    public void start() {
        WebTestSupport.initModel();
    }

    @BeforeMethod
    public void serve() throws IOException {
        asked.set(0);
        dir = Files.createTempDirectory("pictures");
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            final int n = asked.getAndIncrement();
            final byte[] body = {1, 2, 3};
            exchange.getResponseHeaders().add("Retry-After", "1");
            exchange.sendResponseHeaders(n < refusals.length ? refusals[n] : 200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        fetcher = new WebImageFetcher(50) {
            @Override
            HttpURLConnection open(final String url) throws IOException {
                return (HttpURLConnection) new URL("http://127.0.0.1:" + server.getAddress().getPort() + "/").openConnection(java.net.Proxy.NO_PROXY);
            }
        };
    }

    @AfterMethod
    public void stop() {
        server.stop(0);
    }

    private CountDownLatch fetch(final int pictures) {
        final CountDownLatch arrived = new CountDownLatch(pictures);
        for (int i = 0; i < pictures; i++) {
            final String url = ForgeConstants.URL_PIC_SCRYFALL_DOWNLOAD + "set/" + i;
            new Thread(fetcher.getDownloadTask(new String[] {url}, dir.resolve(i + ".full.jpg").toString(), arrived::countDown)).start();
        }
        return arrived;
    }

    @Test
    public void everyPictureOfAnOpeningHandArrivesAfterScryfallsLimit() throws Exception {
        refusals = new int[] {429};
        Assert.assertTrue(fetch(7).await(15, TimeUnit.SECONDS));
        try (var files = Files.list(dir)) {
            Assert.assertEquals(files.count(), 7);
        }
    }

    @Test
    public void aServerErrorIsTriedAgain() throws Exception {
        refusals = new int[] {503, 500};
        Assert.assertTrue(fetch(1).await(10, TimeUnit.SECONDS));
        Assert.assertEquals(asked.get(), 3);
    }

    @Test
    public void aPictureThatDoesNotExistIsNotAskedForAgain() throws Exception {
        refusals = new int[] {404};
        Assert.assertFalse(fetch(1).await(1, TimeUnit.SECONDS));
        Assert.assertEquals(asked.get(), 1);
    }
}
