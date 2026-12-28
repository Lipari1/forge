package forge.web.images;

import forge.ImageKeys;
import forge.gui.FThreads;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgeConstants;
import forge.util.IHasForgeLog;
import forge.util.ImageFetcher;
import forge.util.ImageUtil;
import forge.util.ScryfallRateLimiter;
import forge.util.TextUtil;
import forge.util.ThreadUtil;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Downloads missing card images into the shared image cache, like the desktop and mobile fetchers. It saves the bytes as they
 * arrive, because the browser decodes the picture itself, so neither desktop's ImageIO re-encoding nor mobile's FileHandle writing fits.
 */
public class WebImageFetcher extends ImageFetcher implements IHasForgeLog {
    /** Tries of one picture. A wait for Scryfall's limit to pass does not count as one. */
    private static final int TRIES = 8;
    private static final long LONGEST_WAIT_MS = 60_000;
    private static final ScheduledExecutorService LATER = Executors.newSingleThreadScheduledExecutor(r -> {
        final Thread thread = new Thread(r, "Card image retry");
        thread.setDaemon(true);
        return thread;
    });

    private final long firstWaitMs;

    public WebImageFetcher() {
        this(3000);
    }

    WebImageFetcher(final long firstWaitMs) {
        this.firstWaitMs = firstWaitMs;
    }

    /** The base class drops a request made while Scryfall limits us, and a browser asks only once. So the request waits here. */
    @Override
    public void fetchImage(final String imageKey, final Callback callback) {
        if (ScryfallRateLimiter.isCoolingDown()) {
            LATER.schedule(() -> FThreads.invokeInEdtLater(() -> fetchImage(imageKey, callback)), firstWaitMs, TimeUnit.MILLISECONDS);
        } else {
            super.fetchImage(imageKey, callback);
        }
    }

    @Override
    protected Runnable getDownloadTask(final String[] downloadUrls, final String destPath, final Runnable notifyObservers) {
        return () -> attempt(downloadUrls, destPath, notifyObservers, 1);
    }

    /**
     * Tries each address in turn. As in desktop and mobile, observers hear only of a picture that arrived. The base class never starts the
     * same picture twice, so one that failed for a passing reason, such as Scryfall's limit when a match opens, is tried again here.
     */
    private void attempt(final String[] downloadUrls, final String destPath, final Runnable notifyObservers, final int number) {
        boolean limited = false;
        boolean failed = false;
        for (final String url : downloadUrls) {
            final String address = url.replace("PLANECHASEBG:", "");
            if (ScryfallRateLimiter.shouldSkip(address)) {
                limited = true;
                continue;
            }
            try {
                if (fetch(address, destPath)) {
                    FThreads.invokeInEdtLater(notifyObservers);
                    return;
                }
            } catch (final IOException e) {
                netLog.warn("Card image download failed for {}: {}", address, e.getMessage());
                failed = true;
            }
        }
        // The limit is noted during the request that meets it
        limited |= failed && ScryfallRateLimiter.isCoolingDown();
        if (!limited && (!failed || number >= TRIES)) {
            return;
        }
        final long wait = limited ? firstWaitMs : Math.min(LONGEST_WAIT_MS, firstWaitMs << (number - 1));
        final int next = limited ? number : number + 1;
        LATER.schedule(() -> ThreadUtil.getServicePool().submit(() -> attempt(downloadUrls, destPath, notifyObservers, next)),
                wait, TimeUnit.MILLISECONDS);
    }

    /**
     * Like desktop, a token address that fails is tried again without its set code. Returns false when there is no such picture, and throws
     * when a later try could succeed.
     */
    private boolean fetch(final String url, final String destPath) throws IOException {
        final int set = url.lastIndexOf('_');
        final int type = url.lastIndexOf('.');
        if (!url.contains("tokens") || set < 0 || set > type) {
            return download(url, savedAt(url, destPath));
        }
        try {
            return download(url, savedAt(url, destPath));
        } catch (final IOException e) {
            netLog.warn("Card image download failed for {}: {}", url, e.getMessage());
        }
        final String setless = url.substring(0, set) + url.substring(type);
        return download(setless, savedAt(setless, destPath));
    }

    HttpURLConnection open(final String url) throws IOException {
        return (HttpURLConnection) new URL(url).openConnection();
    }

    /** Saves the picture at url to path. Returns false when the address is not used or has no picture, and throws when it may have one later. */
    private boolean download(final String url, final String path) throws IOException {
        if (disableHostedDownload && url.startsWith(ForgeConstants.URL_CARDFORGE)) {
            return false;
        }
        ScryfallRateLimiter.acquire(url);
        // Another request can have met the limit during the wait
        if (ScryfallRateLimiter.shouldSkip(url)) {
            throw new IOException("Scryfall limits requests");
        }
        final HttpURLConnection c = open(url);
        try {
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("User-Agent", GuiBase.getInterface().getUserAgent());
            c.setConnectTimeout(10000);
            c.setReadTimeout(30000);
            final int code = c.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                ScryfallRateLimiter.noteIfRateLimited(code, url, c.getHeaderField("Retry-After"));
                if (code == 429 || code >= 500) {
                    throw new IOException("status " + code);
                }
                return false;
            }
            // Written to a temporary file first, so nothing reads a partial file
            final Path tmp = Paths.get(path + ".tmp");
            Files.createDirectories(tmp.getParent());
            try (InputStream in = c.getInputStream()) {
                Files.copy(in, tmp, StandardCopyOption.REPLACE_EXISTING);
            }
            if (Files.size(tmp) == 0) {
                Files.delete(tmp);
                return false;
            }
            final Path target = Paths.get(ImageUtil.isWebp(tmp.toFile()) ? ImageKeys.withExtension(path, ".webp") : path);
            Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
            return true;
        } finally {
            c.disconnect();
        }
    }

    /** Scryfall's pictures have a border, so they are saved under the .fullborder name that Forge looks for first. */
    private static String savedAt(final String url, final String destPath) {
        final boolean scryfall = url.startsWith(ForgeConstants.URL_PIC_SCRYFALL_DOWNLOAD) || url.startsWith(ForgeConstants.URL_SCRYFALL_CDN);
        final String path = url.contains(".fullborder.") || scryfall ? TextUtil.fastReplace(destPath, ".full.", ".fullborder.") : destPath;
        // An art crop keeps its name, because renaming it to .fullborder hides it from the sleeve cache
        if (!path.contains(".full") && !path.contains(".artcrop") && scryfall
                && !destPath.startsWith(ForgeConstants.CACHE_TOKEN_PICS_DIR) && !destPath.startsWith(ForgeConstants.CACHE_PLANECHASE_PICS_DIR)) {
            return path.replace(".jpg", ".fullborder.jpg");
        }
        return path;
    }
}
