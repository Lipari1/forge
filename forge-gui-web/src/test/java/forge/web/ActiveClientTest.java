package forge.web;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import forge.card.CardStateName;
import forge.card.mana.ManaAtom;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameState;
import forge.game.card.Card;
import forge.game.phase.PhaseHandler;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import forge.gamemodes.net.DeltaPacket;
import forge.player.AvailableMana;
import forge.web.match.MatchProbe;
import forge.web.match.WebGuiGame;
import org.testng.Assert;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

public class ActiveClientTest {
    @BeforeClass
    public void setUp() {
        WebTestSupport.initModel();
    }

    // Basic lands only, so the AI does nothing. The cards a test needs are placed with a GameState, never drawn
    private static Deck plains() {
        return TestDecks.of("Plains", "Plains", 40);
    }

    private static Deck forests() {
        return TestDecks.of("Forests", "Forest", 40);
    }

    // GameState calls the first player "human" and the second "ai", whoever controls them
    private static void giveWebSeat(final Game game, final String hand, final String battlefield, final String library) throws InterruptedException {
        giveWebSeat(game, hand, battlefield, library, "", "");
    }

    private static void giveWebSeat(final Game game, final String hand, final String battlefield, final String library, final String aiBattlefield,
            final String aiHand) throws InterruptedException {
        final boolean webFirst = WebTestSupport.isWebSeat(game.getPlayers().get(0));
        final String web = webFirst ? "human" : "ai";
        final String ai = webFirst ? "ai" : "human";
        final GameState state = new GameState();
        state.parse(List.of(
                "activeplayer=" + web,
                "activephase=MAIN1",
                "removesummoningsickness=true",
                web + "life=20",
                web + "hand=" + hand,
                web + "battlefield=" + battlefield,
                web + "library=" + library,
                ai + "life=20",
                ai + "hand=" + aiHand,
                ai + "battlefield=" + aiBattlefield,
                ai + "library=Forest;Forest;Forest;Forest;Forest"));
        TestMatch.apply(state, game);
    }

    // Fails if the web seat never gets the Temple's scry or Evolving Wilds' library search, including after a reload while a request is open, or if a property has no JSON form
    @Test(timeOut = 180000)
    public void actingSeatReachesScryAndLibrarySearch() throws Exception {
        TestMatch.play(plains(), forests(), gui -> TestBrowser.held(gui, 50), (local, gui, browser) -> {
            Assert.assertTrue(browser.atOwnMain.await(120, TimeUnit.SECONDS), "the web seat never reached its main phase");

            // The Temple's enter trigger scrys. Evolving Wilds searches the library
            final Game game = local.hostedMatch().getGame();
            giveWebSeat(game, "Temple of Enlightenment", "Evolving Wilds", "Plains;Plains;Plains;Plains;Plains");
            // Placing cards fires no game event. The host's resync sends them while the engine waits for this seat
            WebTestSupport.remoteGui(local.hostedMatch()).updateGameView();
            // A released browser skips a card it does not have yet, and then passes priority
            final int temple = cardKey(game, ZoneType.Hand, true, "Temple of Enlightenment", false);
            final int wilds = cardKey(game, ZoneType.Battlefield, true, "Evolving Wilds", false);
            WebHubTest.awaitTrue(() -> MatchProbe.objects(browser.model).keySet().containsAll(List.of(temple, wilds)),
                    "the browser never got the cards");
            // Release one card at a time, so the Wilds activation cannot interleave with the Temple's trigger
            browser.release("Hand:Temple of Enlightenment");
            WebHubTest.awaitTrue(() -> asked(browser, "manipulate"), "no scry reached the browser");

            browser.release("Battlefield:Evolving Wilds");
            WebHubTest.awaitTrue(() -> shown(browser, "Library"), "no library search reached the browser");
            Assert.assertTrue(browser.reloaded, "no reload happened mid-request");
            Assert.assertEquals(MatchProbe.skippedProperties(gui), 0);
            TestBrowser.command(gui, TestBrowser.action("concede"));
        });
    }

    private static JsonObject takeBack(final String action, final int step) {
        final JsonObject m = TestBrowser.action("takeBack");
        m.addProperty("action", action);
        m.addProperty("step", step);
        return m;
    }

    private static void click(final WebGuiGame gui, final int key) {
        final JsonObject m = TestBrowser.action("selectCard");
        m.addProperty("key", key);
        m.addProperty("menu", false);
        m.addProperty("x", 0);
        m.addProperty("y", 0);
        TestBrowser.command(gui, m);
    }

    private static List<JsonObject> steps(final WebGuiGame gui, final TestBrowser browser) throws InterruptedException {
        final int from = browser.got.size();
        TestBrowser.command(gui, takeBack("LIST", 0));
        final JsonObject list = browser.awaitAfter(from, "takeBackSteps", m -> true);
        Assert.assertNotNull(list, "no list of actions");
        return list.getAsJsonArray("steps").asList().stream().map(JsonElement::getAsJsonObject).toList();
    }

    // A click sent before the host opens the prompt is dropped, so click again while nothing happens
    private static void clickUntil(final WebGuiGame gui, final TestBrowser browser, final Game game, final int key, final BooleanSupplier done)
            throws InterruptedException {
        for (int i = 0; i < 40 && !done.getAsBoolean(); i++) {
            if (i % 8 == 0) {
                click(gui, key);
            }
            Thread.sleep(250);
        }
        Assert.assertTrue(done.getAsBoolean(), "the click did nothing in " + game.getPhaseHandler() + ", stack " + game.getStack()
                + ", prompt " + browser.last("prompt") + ", request " + browser.last("request"));
        Thread.sleep(500);
    }

    // Fails if several actions of a turn cannot be taken back at once, if a card drawn since is not told, or if the game does not go on after it
    @Test(timeOut = 180000)
    public void turnGoesBackPastSeveralActions() throws Exception {
        TestMatch.play(plains(), forests(), gui -> new TestBrowser(gui, false), (local, gui, browser) -> {
            keepAndHoldPriority(gui, browser);
            final Game game = local.hostedMatch().getGame();
            final PhaseHandler phases = game.getPhaseHandler();
            // A land can be played only in the seat's own main phase, and the computer may have gone first
            for (int i = 0; i < 400 && !(WebTestSupport.isWebSeat(phases.getPlayerTurn()) && phases.is(PhaseType.MAIN1) && atPriority(browser)); i++) {
                if (okEnabled(browser)) {
                    TestBrowser.command(gui, TestBrowser.action("ok"));
                }
                Thread.sleep(150);
            }
            giveWebSeat(game, "Plains;Memnite;Plains", "Jayemdae Tome;Plains;Plains;Plains;Plains", "Plains;Plains;Plains;Plains");
            WebTestSupport.remoteGui(local.hostedMatch()).updateGameView();
            final Player web = game.getPlayers().stream().filter(WebTestSupport::isWebSeat).findFirst().orElseThrow();
            // The prompt that is open now is from before the cards were placed, so one ability starts the list
            clickUntil(gui, browser, game, cardKey(game, ZoneType.Hand, true, "Plains", false), () -> web.getCardsIn(ZoneType.Hand).size() == 2);
            clickUntil(gui, browser, game, cardKey(game, ZoneType.Hand, true, "Memnite", false), () -> !game.getStack().isEmpty() && atPriority(browser));
            TestBrowser.command(gui, TestBrowser.action("ok"));
            WebHubTest.awaitTrue(() -> game.getStack().isEmpty() && web.getCardsIn(ZoneType.Battlefield).size() == 7, "Memnite did not resolve");
            Thread.sleep(500);
            click(gui, cardKey(game, ZoneType.Battlefield, true, "Jayemdae Tome", false));
            WebHubTest.awaitTrue(() -> browser.last("prompt").get("paying").getAsBoolean() && okEnabled(browser), "the Tome asked for no mana");
            TestBrowser.command(gui, TestBrowser.action("ok"));
            WebHubTest.awaitTrue(() -> !game.getStack().isEmpty() && atPriority(browser) && okEnabled(browser), "the Tome was not activated");
            Thread.sleep(500);
            TestBrowser.command(gui, TestBrowser.action("ok"));
            WebHubTest.awaitTrue(() -> web.getCardsIn(ZoneType.Hand).size() == 2 && game.getStack().isEmpty(), "no card was drawn");
            Thread.sleep(500);

            final List<JsonObject> steps = steps(gui, browser);
            Assert.assertTrue(steps.size() >= 2, "too few actions: " + steps);
            final JsonObject first = steps.stream().filter(s -> s.toString().contains("Memnite")).findFirst().orElseThrow();
            Assert.assertTrue(first.get("revealed").getAsBoolean(), "the drawn card is not told: " + steps);
            // The computer always agrees, so with no other person at the table nobody is asked
            TestBrowser.command(gui, takeBack("REQUEST", first.get("id").getAsInt()));
            WebHubTest.awaitTrue(() -> web.getCardsIn(ZoneType.Battlefield).size() == 6, "the game did not go back");
            Thread.sleep(800);
            Assert.assertEquals(web.getCardsIn(ZoneType.Hand).stream().map(Card::getName).sorted().toList(), List.of("Memnite", "Plains"));
            Assert.assertEquals(web.getCardsIn(ZoneType.Library).size(), 4);
            Assert.assertTrue(web.getCardsIn(ZoneType.Battlefield).stream().noneMatch(Card::isTapped), "something stayed tapped");
            Assert.assertTrue(steps(gui, browser).stream().noneMatch(s -> s.toString().contains("Memnite")), "Memnite is still in the list");

            Assert.assertTrue(atPriority(browser), "no priority after going back");
            click(gui, cardKey(game, ZoneType.Hand, true, "Memnite", false));
            WebHubTest.awaitTrue(() -> !game.getStack().isEmpty(), "Memnite cannot be cast again");
            TestBrowser.command(gui, TestBrowser.action("concede"));
        });
    }

    // Each case is a battlefield, then the total now and untapped, then the most white, blue, black, red, green and colorless mana now
    @Test(timeOut = 180000)
    public void availableManaCountsWhatPermanentsMake() throws Exception {
        final Object[][] cases = {
                {"Plains;Plains;Island", 3, 3, new int[] {2, 1, 0, 0, 0, 0}},
                {"Plains;Island|Tapped", 1, 2, new int[] {1, 0, 0, 0, 0, 0}},
                {"Tundra;Tundra;Sol Ring", 4, 4, new int[] {2, 2, 0, 0, 0, 2}},
                {"City of Brass;Forest", 2, 2, new int[] {1, 1, 1, 1, 2, 0}},
                {"Island;Dimir Signet", 2, 2, new int[] {0, 1, 1, 0, 0, 0}},
                {"Dimir Signet", 0, 0, new int[] {0, 0, 0, 0, 0, 0}},
                {"Swamp;Swamp;Swamp;Cabal Coffers", 4, 4, new int[] {0, 0, 4, 0, 0, 0}},
                {"Mirari's Wake;Forest;Plains", 4, 4, new int[] {2, 0, 0, 0, 2, 0}},
                {"Nyxbloom Ancient;Forest", 3, 3, new int[] {0, 0, 0, 0, 3, 0}},
                {"Llanowar Elves;Exotic Orchard", 2, 2, new int[] {0, 0, 0, 0, 2, 0}},
                {"Gilded Lotus", 3, 3, new int[] {3, 3, 3, 3, 3, 0}},
                {"Cascade Bluffs;Island", 2, 2, new int[] {0, 2, 0, 2, 0, 1}},
        };
        TestMatch.play(plains(), forests(), gui -> TestBrowser.held(gui, 50), (local, gui, browser) -> {
            Assert.assertTrue(browser.atOwnMain.await(120, TimeUnit.SECONDS), "the web seat never reached its main phase");
            final Game game = local.hostedMatch().getGame();
            final Player web = game.getPlayers().stream().filter(WebTestSupport::isWebSeat).findFirst().orElseThrow();
            final StringBuilder wrong = new StringBuilder();
            for (final Object[] c : cases) {
                giveWebSeat(game, "", (String) c[0], "Plains;Plains;Plains;Plains", "Forest", "");
                final CompletableFuture<Map<Byte, Integer>> counted = new CompletableFuture<>();
                game.getAction().invoke(() -> {
                    try {
                        counted.complete(AvailableMana.of(web));
                    } catch (final RuntimeException e) {
                        counted.completeExceptionally(e);
                    }
                });
                final Map<Byte, Integer> mana = counted.get(30, TimeUnit.SECONDS);
                final int[] colors = new int[ManaAtom.MANATYPES.length];
                for (int i = 0; i < colors.length; i++) {
                    colors[i] = mana.get(ManaAtom.MANATYPES[i]);
                }
                final String expected = c[1] + "/" + c[2] + Arrays.toString((int[]) c[3]);
                final String found = mana.get(AvailableMana.TOTAL) + "/" + mana.get(AvailableMana.UNTAPPED) + Arrays.toString(colors);
                if (!expected.equals(found)) {
                    wrong.append("\n").append(c[0]).append(": expected ").append(expected).append(" found ").append(found);
                }
            }
            Assert.assertEquals(wrong.toString(), "");
            TestBrowser.command(gui, TestBrowser.action("concede"));
        });
    }

    private static boolean asked(final TestBrowser browser, final String kind) {
        return browser.all("request").stream().anyMatch(m -> kind.equals(m.get("kind").getAsString()));
    }

    private static boolean shown(final TestBrowser browser, final String zone) {
        return browser.all("zones").stream().flatMap(m -> m.getAsJsonArray("show").asList().stream())
                .anyMatch(z -> zone.equals(z.getAsJsonObject().get("zone").getAsString()));
    }

    private static boolean atPriority(final TestBrowser browser) {
        final JsonObject prompt = browser.last("prompt");
        return prompt.has("priority") && prompt.get("priority").getAsBoolean();
    }

    private static boolean okEnabled(final TestBrowser browser) {
        return browser.last("prompt").getAsJsonObject("ok").get("enabled").getAsBoolean();
    }

    // Answers the pre-game prompts with OK, then waits at the first priority prompt and returns that turn's number
    private static int keepAndHoldPriority(final WebGuiGame gui, final TestBrowser browser) throws InterruptedException {
        for (int i = 0; i < 6000 && !(browser.turn() > 0 && okEnabled(browser) && atPriority(browser)); i++) {
            if (browser.turn() == 0 && okEnabled(browser)) {
                // A press sent before the host registers the input is dropped, so press again if no new prompt follows
                final int prompts = browser.all("prompt").size();
                TestBrowser.command(gui, TestBrowser.action("ok"));
                for (int j = 0; j < 300 && browser.all("prompt").size() == prompts; j++) {
                    Thread.sleep(10);
                }
            } else {
                Thread.sleep(10);
            }
        }
        final int held = browser.turn();
        Assert.assertTrue(held > 0, "the web seat never got priority; last prompt " + browser.last("prompt"));
        return held;
    }

    private static int cardKey(final Game game, final ZoneType zone, final boolean webSeat, final String name, final boolean faceDown) {
        for (final Player p : game.getPlayers()) {
            if (WebTestSupport.isWebSeat(p) != webSeat) {
                continue;
            }
            for (final Card c : p.getCardsIn(zone)) {
                if (c.isFaceDown() == faceDown && name.equals(c.getState(CardStateName.Original).getName())) {
                    return DeltaPacket.makeDeltaKey(DeltaPacket.TYPE_CARD_VIEW, c.getId());
                }
            }
        }
        throw new AssertionError("no " + name + " in " + zone);
    }

    private static JsonArray faces(final WebGuiGame gui, final TestBrowser browser, final int key) throws InterruptedException {
        final JsonObject request = TestBrowser.action("detail");
        request.addProperty("key", key);
        TestBrowser.command(gui, request);
        for (int i = 0; i < 500; i++) {
            for (final JsonObject m : browser.all("detail")) {
                if (m.get("key").getAsInt() == key) {
                    return m.getAsJsonArray("faces");
                }
            }
            Thread.sleep(10);
        }
        throw new AssertionError("no detail for card " + key);
    }

    // Fails if card detail leaves out a face of a double-faced, split or own face-down card, shows another face or the name of an opponent's face-down card, or the visible list holds the opponent's hand card or leaves out the player's own hand or face-down card
    @Test(timeOut = 180000)
    public void cardDetailShowsOtherFacesOnlyToThoseWhoMaySeeThem() throws Exception {
        TestMatch.play(plains(), forests(), gui -> new TestBrowser(gui, false), (local, gui, browser) -> {
            keepAndHoldPriority(gui, browser);
            final Game game = local.hostedMatch().getGame();
            giveWebSeat(game, "Fire // Ice", "Delver of Secrets;Grizzly Bears|FaceDown", "Plains;Plains;Plains", "Grizzly Bears|FaceDown", "Llanowar Elves");
            WebTestSupport.remoteGui(local.hostedMatch()).updateGameView();
            final int delver = cardKey(game, ZoneType.Battlefield, true, "Delver of Secrets", false);
            final int split = cardKey(game, ZoneType.Hand, true, "Fire // Ice", false);
            final int ownFaceDown = cardKey(game, ZoneType.Battlefield, true, "Grizzly Bears", true);
            final int theirFaceDown = cardKey(game, ZoneType.Battlefield, false, "Grizzly Bears", true);
            final int theirHand = cardKey(game, ZoneType.Hand, false, "Llanowar Elves", false);
            WebHubTest.awaitTrue(() -> MatchProbe.objects(browser.model).keySet().containsAll(List.of(delver, split, ownFaceDown, theirFaceDown)),
                    "the browser never got the cards");
            // Each state lists the visible cards among all those sent so far, so the latest state covers these cards
            final List<Integer> visible = browser.last("state").getAsJsonArray("visible").asList().stream().map(JsonElement::getAsInt).toList();
            Assert.assertTrue(visible.containsAll(List.of(split, ownFaceDown)), "the player's own hand or face-down card is not visible: " + visible);
            Assert.assertFalse(visible.contains(theirHand), "the opponent's hand card is visible: " + visible);

            Assert.assertEquals(faces(gui, browser, delver).size(), 2, "a double-faced card shows both faces");
            Assert.assertEquals(faces(gui, browser, split).size(), 3, "a split card shows the whole card and each half");
            Assert.assertEquals(faces(gui, browser, ownFaceDown).size(), 2, "the owner sees the face of their face-down card");
            final JsonArray hidden = faces(gui, browser, theirFaceDown);
            Assert.assertEquals(hidden.size(), 1, "an opponent's face-down card offers another face");
            Assert.assertFalse(hidden.toString().contains("Grizzly"), "an opponent's face-down card revealed its name: " + hidden);
            TestBrowser.command(gui, TestBrowser.action("concede"));
        });
    }

    // Fails if the player the web seat picks for Jötun Grunt's "whose graveyard" choice does not map back across netplay to that player, so the Grunt is sacrificed
    @Test(timeOut = 180000)
    public void playerChoicePromptIsAnsweredFromTheWebSeat() throws Exception {
        // Passes priority, takes the first option of optional choices and presses OK to pay costs
        TestMatch.play(plains(), forests(), gui -> TestBrowser.held(gui, 50), (local, gui, browser) -> {
            Assert.assertTrue(browser.atOwnMain.await(120, TimeUnit.SECONDS), "the web seat never reached its main phase");
            final Game game = local.hostedMatch().getGame();
            final boolean webFirst = WebTestSupport.isWebSeat(game.getPlayers().get(0));
            final String web = webFirst ? "human" : "ai";
            final String ai = webFirst ? "ai" : "human";
            final GameState state = new GameState();
            // The computer's turn is ending, so the web seat's upkeep comes next
            state.parse(List.of(
                    "activeplayer=" + ai,
                    "activephase=END_OF_TURN",
                    web + "life=20",
                    ai + "life=20",
                    web + "battlefield=J\u00f6tun Grunt",
                    web + "graveyard=Plains;Plains;Plains",
                    web + "hand=",
                    web + "library=Plains;Plains;Plains;Plains;Plains",
                    ai + "battlefield=",
                    ai + "graveyard=",
                    ai + "hand=",
                    ai + "library=Forest;Forest;Forest;Forest;Forest"));
            TestMatch.apply(state, game);
            WebTestSupport.remoteGui(local.hostedMatch()).updateGameView();
            final Player seat = game.getPlayers().get(webFirst ? 0 : 1);
            final int turn = game.getPhaseHandler().getTurn();
            browser.release();
            // Wait for the web seat's next turn, past the upkeep that asks for the payment
            WebHubTest.awaitTrue(() -> game.getPhaseHandler().getTurn() > turn && game.getPhaseHandler().getPhase().isAfter(PhaseType.UPKEEP),
                    () -> "the next turn's upkeep never ended: turn " + game.getPhaseHandler().getTurn() + " in " + game.getPhaseHandler().getPhase());
            Assert.assertEquals(game.getPhaseHandler().getPlayerTurn(), seat, "the web seat's next turn never came: turn "
                    + game.getPhaseHandler().getTurn() + " in " + game.getPhaseHandler().getPhase());
            boolean gruntSurvived = false;
            for (final Card c : seat.getCardsIn(ZoneType.Battlefield)) {
                gruntSurvived |= c.getName().startsWith("J");
            }
            Assert.assertTrue(gruntSurvived, "the cumulative upkeep went unpaid and the Grunt was sacrificed");
            Assert.assertEquals(seat.getCardsIn(ZoneType.Graveyard).size(), 1, "two cards should have left the graveyard");
            TestBrowser.command(gui, TestBrowser.action("concede"));
        });
    }
}
