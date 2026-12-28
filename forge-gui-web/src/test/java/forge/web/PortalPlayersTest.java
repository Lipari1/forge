package forge.web;

import com.google.gson.JsonObject;
import forge.web.WebServer.PortalPlayer;
import org.testng.annotations.Test;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

/** Behind the table portal, a player is who their account says, and only the account that opened the table can host it. */
public class PortalPlayersTest extends WebHubTest {
    private TestBrowser arrive(final String id, final String name, final boolean mayHost) {
        final TestBrowser browser = new TestBrowser();
        browsers.add(browser);
        sessions.connected(browser, new PortalPlayer(id, name, mayHost));
        return browser;
    }

    private static JsonObject hello(final TestBrowser browser) throws InterruptedException {
        return browser.awaitMatching("hello", h -> true, "no hello");
    }

    @Test
    public void onlyTheOpenerHosts() throws InterruptedException {
        final TestBrowser guest = arrive("guest", "Bruno", false);
        final JsonObject first = hello(guest);
        assertFalse(first.get("canClaimHost").getAsBoolean());
        assertEquals(first.get("playerName").getAsString(), "Bruno");
        send(guest, TestBrowser.action("claimHost"));
        assertFalse(hello(guest).get("host").getAsBoolean());

        final JsonObject host = hello(arrive("opener", "Alice", true));
        assertTrue(host.get("host").getAsBoolean());
        assertEquals(host.get("playerName").getAsString(), "Alice");

        send(guest, message("setName", "name", "Someone else"));
        assertEquals(hello(guest).get("playerName").getAsString(), "Bruno");
    }
}
