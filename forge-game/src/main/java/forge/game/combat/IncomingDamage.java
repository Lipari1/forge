package forge.game.combat;

import java.util.List;

import forge.game.Game;
import forge.game.card.Card;
import forge.game.keyword.Keyword;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.staticability.StaticAbilityAssignCombatDamageAsUnblocked;

/** What each player takes in the current combat if nothing changes any more, counting the blocks declared so far. It is shown to the table and changes nothing. */
public final class IncomingDamage {
    private IncomingDamage() {}

    public static void update(final Game game) {
        final Combat combat = game.getCombat();
        final PhaseType phase = game.getPhaseHandler().getPhase();
        final boolean pending = combat != null && phase != null && phase.isAfter(PhaseType.COMBAT_BEGIN) && phase.isBefore(PhaseType.COMBAT_DAMAGE);
        for (final Player p : game.getRegisteredPlayers()) {
            int damage = 0;
            int poison = 0;
            if (pending && !p.hasLost()) {
                for (final Card attacker : combat.getAttackersOf(p)) {
                    final int hit = damageTo(p, attacker, combat);
                    if (hit <= 0) {
                        continue;
                    }
                    final int hits = strikesLeft(attacker, phase);
                    if (attacker.isInfectDamage(p)) {
                        poison += hit * hits;
                    } else {
                        damage += hit * hits;
                    }
                    if (hits > 0) {
                        poison += attacker.getKeywordMagnitude(Keyword.TOXIC) * hits;
                    }
                }
            }
            p.getView().setIncoming(damage, poison);
        }
    }

    /** First strikers have dealt their damage once the first strike step's damage is dealt. */
    private static int strikesLeft(final Card attacker, final PhaseType phase) {
        if (phase == PhaseType.COMBAT_FIRST_STRIKE_DAMAGE) {
            return attacker.hasFirstStrike() && !attacker.hasDoubleStrike() ? 0 : 1;
        }
        return attacker.hasDoubleStrike() ? 2 : 1;
    }

    private static int damageTo(final Player p, final Card attacker, final Combat combat) {
        int damage = attacker.getNetCombatDamage();
        final List<Card> blockers = combat.getBlockers(attacker);
        final AttackingBand band = combat.getBandOfAttacker(attacker);
        // Blocked stays true when the blockers are gone. While blocks are being declared only the blockers say it
        final boolean blocked = !blockers.isEmpty() || (band != null && Boolean.TRUE.equals(band.isBlocked()));
        if (blocked && !StaticAbilityAssignCombatDamageAsUnblocked.assignCombatDamageAsUnblocked(attacker)) {
            if (!attacker.hasKeyword(Keyword.TRAMPLE)) {
                return 0;
            }
            for (final Card blocker : blockers) {
                final int lethal = Math.max(0, blocker.getLethalDamage());
                damage -= attacker.hasKeyword(Keyword.DEATHTOUCH) ? Math.min(1, lethal) : lethal;
            }
        }
        if (damage <= 0) {
            return 0;
        }
        damage = p.staticReplaceDamage(damage, attacker, true);
        return p.staticDamagePrevention(damage, 0, attacker, true);
    }
}
