package forge.gamemodes.match;

import java.io.Serializable;
import java.util.List;

import forge.game.DrawOffer;
import forge.game.player.PlayerView;

/** What a player asks of the whole table: to go back in the turn, or to concede to an infinite combo. The client {@link TakeBackAction} and what the server answers. */
public final class TakeBackMessage {
    private TakeBackMessage() {}

    /** Client -> server command. */
    public enum TakeBackAction { LIST, REQUEST, CLAIM_WIN, ACCEPT, DECLINE }

    /** Terminal outcome of a request (null while voting). GONE: the turn moved on, so there is nothing to go back to. TOO_SOON: the asker was just refused. */
    public enum Result { ACCEPTED, DECLINED, EXPIRED, GONE, TOO_SOON }

    /** A point of the turn. text is what happened right after it, one action a line. */
    public record Step(int id, PlayerView player, String text, boolean revealed) implements Serializable {}

    public record Entry(PlayerView player, DrawOffer.Vote vote) implements Serializable {}

    /** Server -> client snapshot of a request: who asked, what would be taken back, newest first, and every other player's vote. claim is true if the others are asked to concede. */
    public record Status(PlayerView asker, boolean claim, List<String> undone, boolean revealed, int seconds, List<Entry> entries, Result result) implements Serializable {}
}
