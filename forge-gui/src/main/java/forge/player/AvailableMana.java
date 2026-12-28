package forge.player;

import forge.ai.ComputerUtilMana;
import forge.card.MagicColor;
import forge.card.mana.ManaAtom;
import forge.card.mana.ManaCostShard;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardUtil;
import forge.game.cost.Cost;
import forge.game.player.Player;
import forge.game.spellability.AbilityManaPart;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import org.apache.commons.lang3.StringUtils;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The most mana a player's permanents and mana pool can give, in all and of each color. Each color is counted on its own: a land that
 * makes white or blue counts for both, so the colors add up to more than the total. Cards in hand are left out, because the counts are
 * part of the player's view, which other players receive.
 *
 * <p>Runs on the game thread only, because it sets the color choice of each ability for a moment.
 */
public final class AvailableMana {
    /** The key of the total. A color's key is its {@link ManaAtom}. */
    public static final byte TOTAL = 0;
    /** Added to a key, gives the same count with every permanent untapped. */
    public static final byte UNTAPPED = 64;

    private static final byte[] COLORS = ManaAtom.MANATYPES;
    private static final ManaCostShard[] SHARDS = new ManaCostShard[COLORS.length];
    static {
        for (int i = 0; i < COLORS.length; i++) {
            SHARDS[i] = ManaCostShard.parseNonGeneric(symbol(i));
        }
    }

    /** What one ability gives. The amount of each color is as if that color were chosen. */
    private static final class Yield {
        private int total;
        private final int[] colors = new int[COLORS.length];

        private void atLeast(final Yield other) {
            total = Math.max(total, other.total);
            for (int i = 0; i < colors.length; i++) {
                colors[i] = Math.max(colors[i], other.colors[i]);
            }
        }
    }

    /** An ability that costs mana, such as a Signet's. free is what the same card gives without paying. */
    private record Paid(int cost, Yield yield, Yield free) {
    }

    private AvailableMana() {
    }

    public static Map<Byte, Integer> of(final Player player) {
        final Yield now = new Yield();
        now.total = player.getManaPool().totalMana();
        for (int i = 0; i < COLORS.length; i++) {
            now.colors[i] = player.getManaPool().getAmountOfColor(COLORS[i]);
        }
        final Yield untapped = new Yield();
        final List<Paid> paidNow = new ArrayList<>();
        final List<Paid> paidUntapped = new ArrayList<>();
        for (final ZoneType zone : new ZoneType[] {ZoneType.Battlefield, ZoneType.Command}) {
            for (final Card card : player.getCardsIn(zone)) {
                addCard(card, player, now, untapped, paidNow, paidUntapped);
            }
        }
        pay(now, paidNow);
        pay(untapped, paidUntapped);

        final Map<Byte, Integer> result = new HashMap<>();
        result.put(TOTAL, now.total);
        result.put(UNTAPPED, Math.max(now.total, untapped.total));
        for (int i = 0; i < COLORS.length; i++) {
            result.put(COLORS[i], now.colors[i]);
            result.put((byte) (COLORS[i] + UNTAPPED), Math.max(now.colors[i], untapped.colors[i]));
        }
        return result;
    }

    private static void addCard(final Card card, final Player player, final Yield now, final Yield untapped,
            final List<Paid> paidNow, final List<Paid> paidUntapped) {
        final Yield freeNow = new Yield();
        final Yield freeUntapped = new Yield();
        for (final SpellAbility ability : card.getManaAbilities()) {
            ability.setActivatingPlayer(player);
            final boolean playable = ability.canPlay();
            if (!playable && !card.isTapped() && !card.isSick()) {
                continue;
            }
            final Yield yield = yieldOf(ability, player);
            final Cost cost = ability.getPayCosts();
            final int mana = cost != null && cost.hasManaCost() ? cost.getCostMana().getMana().getCMC() : 0;
            if (mana > 0) {
                paidUntapped.add(new Paid(mana, yield, freeUntapped));
                if (playable) {
                    paidNow.add(new Paid(mana, yield, freeNow));
                }
            } else {
                freeUntapped.atLeast(yield);
                if (playable) {
                    freeNow.atLeast(yield);
                }
            }
        }
        add(now, freeNow);
        add(untapped, freeUntapped);
    }

    private static void add(final Yield sum, final Yield part) {
        sum.total += part.total;
        for (int i = 0; i < COLORS.length; i++) {
            sum.colors[i] += part.colors[i];
        }
    }

    /** Adds what the abilities that cost mana give beyond their cost. A color's sources pay for its own mana only when no others are left. */
    private static void pay(final Yield sum, final List<Paid> abilities) {
        final int[] others = new int[COLORS.length];
        for (int i = 0; i < COLORS.length; i++) {
            others[i] = sum.total - sum.colors[i];
        }
        for (final Paid paid : abilities) {
            if (sum.total - paid.free.total < paid.cost) {
                continue;
            }
            sum.total += Math.max(0, paid.yield.total - paid.cost - paid.free.total);
            for (int i = 0; i < COLORS.length; i++) {
                // The card's own free mana is given up for this ability, so it cannot pay
                final int left = others[i] - (paid.free.total - paid.free.colors[i]);
                final int byOthers = Math.max(0, Math.min(paid.cost, left));
                final int gain = paid.yield.colors[i] - (paid.cost - byOthers) - paid.free.colors[i];
                if (gain > 0) {
                    sum.colors[i] += gain;
                    others[i] = left - byOthers;
                }
            }
        }
    }

    private static Yield yieldOf(final SpellAbility ability, final Player player) {
        final List<SpellAbility> parts = new ArrayList<>();
        final List<String> before = new ArrayList<>();
        boolean chooses = false;
        for (SpellAbility part = ability; part != null; part = part.getSubAbility()) {
            final AbilityManaPart mana = part.getManaPart();
            if (mana != null) {
                parts.add(part);
                before.add(mana.getExpressChoice());
                chooses |= choosesColor(part);
            }
        }
        final Yield yield = new Yield();
        try {
            for (int i = 0; i < COLORS.length; i++) {
                if (chooses) {
                    for (final SpellAbility part : parts) {
                        choose(part, i);
                    }
                }
                final String produced = ComputerUtilMana.predictMana(ability, player, SHARDS[i]);
                final int[] counts = new int[COLORS.length];
                int total = 0;
                for (final String symbol : StringUtils.split(produced, ' ')) {
                    final int color = List.of("W", "U", "B", "R", "G", "C").indexOf(symbol);
                    if (color >= 0) {
                        counts[indexOf(MagicColor.WUBRGC[color])]++;
                        total++;
                    } else if (StringUtils.isNumeric(symbol)) {
                        total += Integer.parseInt(symbol);
                        counts[indexOf((byte) ManaAtom.COLORLESS)] += Integer.parseInt(symbol);
                    }
                }
                yield.total = Math.max(yield.total, total);
                yield.colors[i] = Math.max(yield.colors[i], counts[i]);
            }
        } finally {
            for (int i = 0; i < parts.size(); i++) {
                parts.get(i).getManaPart().setExpressChoice(before.get(i));
            }
        }
        return yield;
    }

    private static int indexOf(final byte color) {
        for (int i = 0; i < COLORS.length; i++) {
            if (COLORS[i] == color || color == 0 && COLORS[i] == ManaAtom.COLORLESS) {
                return i;
            }
        }
        throw new IllegalArgumentException("no color " + color);
    }

    private static String symbol(final int color) {
        return COLORS[color] == ManaAtom.COLORLESS ? "C" : MagicColor.toShortString(COLORS[color]);
    }

    private static boolean choosesColor(final SpellAbility part) {
        final AbilityManaPart mana = part.getManaPart();
        return mana.isAnyMana() || mana.isComboMana() || part.getApi() == ApiType.ManaReflected || mana.choosesColorOnResolution(part);
    }

    /** Has the part make the color, or nothing when it cannot. */
    private static void choose(final SpellAbility part, final int color) {
        final AbilityManaPart mana = part.getManaPart();
        if (!choosesColor(part)) {
            return;
        }
        final String symbol = symbol(color);
        final boolean can;
        if (part.getApi() == ApiType.ManaReflected) {
            final Set<String> colors = CardUtil.getReflectableManaColors(part);
            can = colors.contains(COLORS[color] == ManaAtom.COLORLESS ? MagicColor.Constant.COLORLESS : MagicColor.toLongString(COLORS[color]));
        } else if (mana.isComboMana()) {
            can = List.of(mana.getComboColors(part).split(" ")).contains(symbol);
        } else {
            can = COLORS[color] != ManaAtom.COLORLESS;
        }
        // A combination is named mana by mana. "-" is no mana, where an empty choice would mean that none was made yet
        mana.setExpressChoice(!can ? "-" : mana.isComboMana() ? StringUtils.repeat(symbol, " ", part.amountOfManaGenerated(false)) : symbol);
    }
}
