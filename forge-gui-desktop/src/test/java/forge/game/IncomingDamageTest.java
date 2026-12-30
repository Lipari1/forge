package forge.game;

import org.testng.AssertJUnit;
import org.testng.annotations.Test;

import forge.ai.AITest;
import forge.game.card.Card;
import forge.game.combat.Combat;
import forge.game.combat.IncomingDamage;
import forge.game.phase.PhaseType;
import forge.game.player.Player;

public class IncomingDamageTest extends AITest {
    private Game game;
    private Player defender;
    private Combat combat;

    private void attackWith(final String... names) {
        game = initAndCreateGame();
        final Player attacker = game.getPlayers().get(1);
        defender = game.getPlayers().get(0);
        combat = new Combat(attacker);
        for (final String name : names) {
            combat.addAttacker(addCard(name, attacker), defender);
        }
        game.getPhaseHandler().devModeSet(PhaseType.COMBAT_DECLARE_BLOCKERS, attacker);
        game.getPhaseHandler().setCombat(combat);
    }

    private void block(final int attacker, final String name) {
        final Card blocker = addCard(name, defender);
        combat.addBlocker(combat.getAttackers().get(attacker), blocker);
    }

    private void expect(final int damage, final int poison) {
        IncomingDamage.update(game);
        AssertJUnit.assertEquals(damage, defender.getView().getIncomingDamage());
        AssertJUnit.assertEquals(poison, defender.getView().getIncomingPoison());
    }

    @Test
    public void eachBlockLowersTheDamage() {
        attackWith("Craw Wurm", "Craw Wurm", "Grizzly Bears");
        expect(14, 0);
        block(0, "Grizzly Bears");
        expect(8, 0);
        block(2, "Grizzly Bears");
        expect(6, 0);
    }

    @Test
    public void trampleGetsPastItsBlockers() {
        attackWith("Colossal Dreadmaw");
        block(0, "Grizzly Bears");
        expect(4, 0);
        block(0, "Grizzly Bears");
        expect(2, 0);
    }

    @Test
    public void doubleStrikeCountsTwice() {
        attackWith("Fencing Ace");
        expect(2, 0);
    }

    @Test
    public void infectGivesPoison() {
        attackWith("Glistener Elf", "Grizzly Bears");
        expect(2, 1);
    }

    @Test
    public void nothingIsIncomingOnceDamageIsDealt() {
        attackWith("Craw Wurm");
        game.getPhaseHandler().devModeSet(PhaseType.COMBAT_END, game.getPlayers().get(1));
        expect(0, 0);
    }
}
