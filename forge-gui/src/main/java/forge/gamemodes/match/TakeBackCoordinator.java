package forge.gamemodes.match;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import forge.ai.PlayerControllerAi;
import forge.game.DrawOffer;
import forge.game.Game;
import forge.game.player.Player;
import forge.game.undo.TurnHistory;
import forge.gui.interfaces.IGuiGame;
import forge.player.PlayerControllerHuman;

/** Lets a player ask the table to go back to an earlier point of the turn. Every other human still in the game must agree. */
public final class TakeBackCoordinator {
    /** How long the table has to answer. No answer is a no, so an absent player cannot be overruled, or hold the game up. */
    static final int SECONDS = 30;
    /** How long a player waits after a no before asking again, so nobody is pestered. */
    private static final long PAUSE_NANOS = TimeUnit.SECONDS.toNanos(15);

    /** The game ends with its table's process, so one thread is enough for the few votes. */
    private static final ScheduledExecutorService TIMER = Executors.newSingleThreadScheduledExecutor(r -> {
        final Thread t = new Thread(r, "Take back votes");
        t.setDaemon(true);
        return t;
    });

    private record Vote(DrawOffer offer, int step, List<String> undone, boolean revealed) { }

    private static final Map<Game, Vote> VOTES = new WeakHashMap<>();
    private static final Map<Player, Long> REFUSED = new WeakHashMap<>();

    private TakeBackCoordinator() {}

    public static synchronized void act(final Game game, final Player player, final TakeBackMessage.TakeBackAction action, final Integer step) {
        if (player == null || action == null || game.isGameOver() || !game.getPlayers().contains(player)) {
            return;
        }
        switch (action) {
            case LIST -> toGui(player, gui -> gui.showTakeBackSteps(list(game)));
            case REQUEST -> request(game, player, step == null ? 0 : step);
            case ACCEPT, DECLINE -> {
                final Vote vote = VOTES.get(game);
                if (vote != null) {
                    vote.offer().record(player, action == TakeBackMessage.TakeBackAction.ACCEPT);
                    settle(game, vote);
                }
            }
        }
    }

    private static List<TakeBackMessage.Step> list(final Game game) {
        final List<TakeBackMessage.Step> out = new ArrayList<>();
        for (final TurnHistory.Step s : game.getUndoManager().turnHistory().steps(game)) {
            out.add(new TakeBackMessage.Step(s.id(), s.player().getView(), String.join("\n", s.actions()), s.revealed()));
        }
        return out;
    }

    private static void request(final Game game, final Player asker, final int step) {
        if (VOTES.containsKey(game) || game.getUndoManager().turnHistory().hasRequest()) {
            return;
        }
        final List<String> undone = new ArrayList<>();
        TurnHistory.Step target = null;
        for (final TurnHistory.Step s : game.getUndoManager().turnHistory().steps(game)) {
            for (int i = s.actions().size() - 1; i >= 0; i--) {
                undone.add(s.actions().get(i));
            }
            if (s.id() == step) {
                target = s;
                break;
            }
        }
        final List<Player> others = new ArrayList<>(game.getPlayers());
        others.remove(asker);
        final DrawOffer offer = new DrawOffer(asker, others);
        final Vote vote = new Vote(offer, step, undone, target != null && target.revealed());
        if (target == null) {
            broadcast(game, vote, TakeBackMessage.Result.GONE);
            return;
        }
        final Long refused = REFUSED.get(asker);
        if (refused != null && System.nanoTime() - refused < PAUSE_NANOS) {
            broadcast(game, vote, TakeBackMessage.Result.TOO_SOON);
            return;
        }
        for (final Player p : others) {
            if (p.getController() instanceof PlayerControllerAi) {
                offer.record(p, true);
            }
        }
        VOTES.put(game, vote);
        TIMER.schedule(() -> expire(game, vote), SECONDS, TimeUnit.SECONDS);
        settle(game, vote);
    }

    private static synchronized void expire(final Game game, final Vote vote) {
        if (VOTES.remove(game, vote)) {
            broadcast(game, vote, TakeBackMessage.Result.EXPIRED);
        }
    }

    private static void settle(final Game game, final Vote vote) {
        // A player who left has no say any more
        vote.offer().getVotes().keySet().removeIf(p -> !game.getPlayers().contains(p));
        final boolean agreed = !vote.offer().getVotes().containsValue(DrawOffer.Vote.PENDING) && !vote.offer().isDeclined();
        if (!agreed && !vote.offer().isDeclined()) {
            broadcast(game, vote, null);
            return;
        }
        VOTES.remove(game);
        if (!agreed) {
            REFUSED.put(vote.offer().getOfferer(), System.nanoTime());
            broadcast(game, vote, TakeBackMessage.Result.DECLINED);
            return;
        }
        // The turn went on while the others voted, and may be over
        if (game.getUndoManager().turnHistory().steps(game).stream().noneMatch(s -> s.id() == vote.step())) {
            broadcast(game, vote, TakeBackMessage.Result.GONE);
            return;
        }
        broadcast(game, vote, TakeBackMessage.Result.ACCEPTED);
        // Only the game thread may restore. It does so now if it waits at a priority prompt, else at the next one
        game.getUndoManager().turnHistory().request(vote.step());
        for (final Player p : game.getPlayers()) {
            if (p.getController() instanceof PlayerControllerHuman human) {
                human.wakeToGoBack();
            }
        }
    }

    private static void broadcast(final Game game, final Vote vote, final TakeBackMessage.Result result) {
        final List<TakeBackMessage.Entry> entries = new ArrayList<>();
        vote.offer().getVotes().forEach((p, v) -> entries.add(new TakeBackMessage.Entry(p.getView(), v)));
        final TakeBackMessage.Status update = new TakeBackMessage.Status(vote.offer().getOfferer().getView(), List.copyOf(vote.undone()),
                vote.revealed(), SECONDS, entries, result);
        for (final Player p : game.getRegisteredPlayers()) {
            toGui(p, gui -> gui.updateTakeBack(update));
        }
    }

    private static void toGui(final Player player, final Consumer<IGuiGame> show) {
        if (player.getController() instanceof PlayerControllerHuman human && human.getGui() != null) {
            show.accept(human.getGui());
        }
    }
}
