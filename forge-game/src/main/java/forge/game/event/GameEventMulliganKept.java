package forge.game.event;

import forge.game.player.PlayerView;

/** A player kept an opening hand of this many cards. */
public record GameEventMulliganKept(PlayerView player, int cards) implements GameEvent {

    @Override
    public <T> T visit(IGameEventVisitor<T> visitor) {
        return visitor.visit(this);
    }

    @Override
    public String toString() {
        return player + " keeps " + cards;
    }
}
