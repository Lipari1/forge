package forge.gamemodes.match;

import java.io.Serializable;
import java.util.List;

import forge.game.DrawOffer;
import forge.game.player.PlayerView;

/** Going back in the turn with the table's consent: the client {@link TakeBackAction} and what the server answers. */
public final class TakeBackMessage {
    private TakeBackMessage() {}

    /** Client -> server command. */
    public enum TakeBackAction { LIST, REQUEST, ACCEPT, DECLINE }

    /** Terminal outcome of a request (null while voting). GONE: the turn moved on, so there is nothing to go back to. TOO_SOON: the asker was just refused. */
    public enum Result { ACCEPTED, DECLINED, EXPIRED, GONE, TOO_SOON }

    /** A point of the turn. text is what happened right after it, one action a line. */
    public record Step(int id, PlayerView player, String text, boolean revealed) implements Serializable {}

    public record Entry(PlayerView player, DrawOffer.Vote vote) implements Serializable {}

    /** Server -> client snapshot of a request: who asked, what would be taken back, newest first, and every other player's vote. */
    public record Status(PlayerView asker, List<String> undone, boolean revealed, int seconds, List<Entry> entries, Result result) implements Serializable {}
}
