package forge.game.undo;

import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.player.Player;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.Iterator;
import java.util.LinkedList;
import java.util.List;
import java.util.Set;

/**
 * Every priority prompt of the current turn that a human got, so the table can agree to go back to one of them. Unlike
 * the undo of {@link UndoManager}, it reaches past other players' actions, phases and hidden information. So it is used
 * only with the consent of the others, who are told when hidden information was seen since.
 */
public final class TurnHistory {
    /** A point of the turn that can be gone back to. {@code actions} is what happened right after it, never empty. */
    public record Step(int id, Player player, List<String> actions, boolean revealed) { }

    private static final class Point {
        final int id;
        final GameMemento memento;
        final int logSize;
        final Player player;
        /** Hidden information was seen between this point and the next. */
        boolean revealed;

        Point(final int id, final GameMemento memento, final int logSize, final Player player) {
            this.id = id;
            this.memento = memento;
            this.logSize = logSize;
            this.player = player;
        }
    }

    private static final int MAX = 200;
    private static final long MAX_RETAINED_BYTES = Math.min(1L << 29, Runtime.getRuntime().maxMemory() / 8);
    private static final long MIN_FREE_BYTES = 48L << 20;
    private static final Set<GameLogEntryType> ACTIONS = EnumSet.of(GameLogEntryType.LAND, GameLogEntryType.STACK_ADD, GameLogEntryType.COMBAT);

    private final GameMemento.Recorder recorder = new GameMemento.Recorder();
    /** Newest first. Written by the game thread, and read by any. */
    private final LinkedList<Point> points = new LinkedList<>();
    private int turn = -1;
    private int lastId;
    private volatile int requested;

    /** Game thread, right before {@code who} is shown a priority prompt. */
    void checkpoint(final Game game, final Player who) {
        final int now = game.getPhaseHandler().getTurn();
        final Runtime rt = Runtime.getRuntime();
        final long free = rt.maxMemory() - (rt.totalMemory() - rt.freeMemory());
        if (free < Math.max(MIN_FREE_BYTES, 2 * recorder.lastFullCaptureBytes())) {
            clear();
            return;
        }
        synchronized (this) {
            if (now != turn) {
                turn = now;
                points.clear();
                recorder.detach();
            }
            long retained = recorder.liveBytes();
            for (final Point p : points) {
                retained += p.memento.retainedBytes();
            }
            while (!points.isEmpty() && (points.size() >= MAX || retained > MAX_RETAINED_BYTES)) {
                retained -= points.removeLast().memento.retainedBytes();
            }
            if (points.isEmpty()) {
                recorder.detach();
            }
        }
        final GameMemento memento;
        try {
            memento = recorder.capture(game);
        } catch (final RuntimeException | OutOfMemoryError e) {
            System.err.println("Turn history dropped: " + e);
            clear();
            return;
        }
        synchronized (this) {
            points.addFirst(new Point(++lastId, memento, game.getGameLog().size(), who));
        }
    }

    synchronized void clear() {
        points.clear();
        recorder.reset();
    }

    synchronized void noteRevealed() {
        if (!points.isEmpty()) {
            points.getFirst().revealed = true;
        }
    }

    synchronized int newest() {
        return points.isEmpty() ? 0 : points.getFirst().id;
    }

    /** What can be gone back to, newest first. A prompt after which nothing happened is left out. */
    public synchronized List<Step> steps(final Game game) {
        final List<GameLogEntry> log = game.getGameLog().getAllEntries();
        final List<Step> out = new ArrayList<>();
        int end = log.size();
        boolean revealed = false;
        for (final Point p : points) {
            revealed |= p.revealed;
            final List<String> actions = new ArrayList<>();
            for (final GameLogEntry e : log.subList(Math.min(p.logSize, end), end)) {
                if (ACTIONS.contains(e.type())) {
                    actions.add(e.message().strip());
                }
            }
            end = Math.min(p.logSize, end);
            if (!actions.isEmpty()) {
                out.add(new Step(p.id, p.player, List.copyOf(actions), revealed));
            }
        }
        return out;
    }

    /** Asks the game thread to go back at its next priority prompt. */
    public void request(final int id) {
        requested = id;
    }

    /** Game thread. The point to go back to, or 0. */
    int takeRequest() {
        final int id = requested;
        requested = 0;
        return id;
    }

    public boolean hasRequest() {
        return requested != 0;
    }

    /** Game thread. Restores a point and forgets everything after it. Returns the length of the log then, or -1 if nothing was restored. */
    synchronized int restore(final int id) {
        Point target = null;
        for (final Point p : points) {
            if (p.id == id) {
                target = p;
                break;
            }
        }
        if (target == null) {
            return -1;
        }
        if (!target.memento.restore()) {
            clear();
            return -1;
        }
        if (!target.memento.problems.isEmpty()) {
            System.err.println("Turn history problems: " + target.memento.problems);
        }
        for (final Iterator<Point> it = points.iterator(); it.hasNext() && it.next().id != id;) {
            it.remove();
        }
        target.revealed = false;
        return target.logSize;
    }
}
