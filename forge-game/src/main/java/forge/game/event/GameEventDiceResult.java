package forge.game.event;

import java.util.List;

import forge.game.card.CardView;
import forge.game.player.PlayerView;

/** What a player's roll came to, after every change to it. source is the card that asked for the roll, or null. */
public record GameEventDiceResult(PlayerView player, CardView source, int sides, List<Integer> results, List<Integer> ignored) implements GameEvent {

    @Override
    public <T> T visit(IGameEventVisitor<T> visitor) {
        return visitor.visit(this);
    }

    @Override
    public String toString() {
        return player + " rolled " + results;
    }
}
