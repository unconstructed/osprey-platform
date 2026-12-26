import type { StockLevels, StockMix, StockProfile } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import {
  useStockAccount,
  useStockLevels,
  useStockMixes,
  useStockProfile,
} from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { Button, Card, Loaded, RealMoneyNote, Row, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessLine, accessNow, levelName, levelSource, quizDue, tierOf, untilQuiz } from '../trade/access';
import { StocksOff } from '../trade/StocksPanel';
import { stocksBlocked } from '../trade/stocks';
import { LevelReading, LevelTag, MixBar, shared } from './parts';
import { mixForLevel, PAST_NOTE, PLACEHOLDER_NOTE, splitPreview, splitText, worstDropLine } from './stockMixes';

// The Strategies tab's Stocks side, under what you run (Running.tsx): your stock level (or the quiz, until it is
// taken), the mix suggested for your level, Osprey's five stock mixes, Your own stock mix (docs/stocks-plan.md section 5) and a new
// stock rule (section 7). With stocks off (no Alpaca key on
// the server) the level and Osprey's mixes still show; "Stocks aren't switched on yet" takes the place of the
// builder and the rules. With real money on REAL MONEY heads the panel.

/** `from`: its first section's number (what you run comes before it). */
export function StockStrategiesPanel({ from }: { from: number }) {
  const nav = useNav();
  const stocks = useStockAccount();
  const profile = useStockProfile();
  const guide = useStockLevels();
  const mixes = useStockMixes();
  const off = stocksBlocked(stocks.error);
  const suggested = mixForLevel(mixes.data, profile.data?.level ?? null);
  let section = from - 1;
  const n = () => String(++section).padStart(2, '0');
  return (
    <>
      {isReal(stocks.data?.owner) ? (
        <RealMoneyNote body="Real money is on: new stock mixes and rules use real dollars in your stock account." style={styles.top16} />
      ) : null}
      <Section n={n()} title="Your level" hint={<Hint id="stockLevel" />}>
        <Loaded q={profile} label="Loading your stock level" skeleton={<RowsSkeleton label="Loading your stock level" rows={1} rowHeight={88} />}>
          {(p) => (
            <Loaded q={guide} label="Loading your stock level" skeleton={<RowsSkeleton label="Loading your stock level" rows={1} rowHeight={88} />}>
              {(g) => (p.level === null ? <QuizBanner profile={p} guide={g} /> : <LevelCard profile={p} guide={g} />)}
            </Loaded>
          )}
        </Loaded>
      </Section>

      {off ? (
        <View style={styles.top16}>
          <StocksOff />
        </View>
      ) : null}

      {suggested ? (
        <Section n={n()} title="Suggested for you">
          <SuggestedCard mix={suggested} onOpen={() => nav.push({ name: 'stockMix', slug: suggested.slug })} />
        </Section>
      ) : null}

      <Section n={n()} title="Osprey mixes" hint={<Hint id="stockMixes" />}>
        <Loaded q={mixes} label="Loading the stock mixes" skeleton={<RowsSkeleton label="Loading the stock mixes" rows={5} rowHeight={72} />}>
          {(list) => (
            <>
              <Card style={styles.clip}>
                {list.map((m, i) => (
                  <Row
                    key={m.slug}
                    first={i === 0}
                    label={m.name}
                    detail={worstDropLine(m.history) ?? splitText(m.holdings)}
                    right={<LevelTag level={m.level} />}
                    onPress={() => nav.push({ name: 'stockMix', slug: m.slug })}
                  />
                ))}
              </Card>
              {list.some((m) => m.history) ? <Text style={[text.fine, shared.gap8]}>{PAST_NOTE}</Text> : null}
              {list.some((m) => m.placeholder) ? <Text style={[text.fine, shared.gap8]}>{PLACEHOLDER_NOTE}</Text> : null}
            </>
          )}
        </Loaded>
      </Section>

      {off ? null : (
        <Section n={n()} title="Your own stock mix" hint={<Hint id="ownStockMix" />}>
          <Card style={styles.clip}>
            <Row
              first
              label="Build your own mix"
              detail="Pick funds and stocks and their shares, then test it on real past prices."
              onPress={() => nav.push({ name: 'stockBuild' })}
            />
          </Card>
        </Section>
      )}

      {off ? null : (
        <Section n={n()} title="Stock rules" hint={<Hint id="stockRules" />}>
          <Card style={styles.clip}>
            <Row
              first
              label="Make a stock rule"
              detail="Buy a dip, a fast drop or your price, each with a stop-loss. Or take profit and trail a stop on shares you hold."
              onPress={() => nav.push({ name: 'stockRuleNew' })}
            />
          </Card>
        </Section>
      )}
    </>
  );
}

/** After the quiz: the Osprey mix of your level, as a bar of stocks, bonds and T-bills, and the way to its page. */
function SuggestedCard({ mix, onOpen }: { mix: StockMix; onOpen: () => void }) {
  const { cardPad } = useLayout();
  const split = splitPreview(mix.holdings);
  return (
    <Card>
      <View style={{ padding: cardPad }}>
        <View style={shared.between}>
          <Text style={text.label}>For your level</Text>
          <LevelTag level={mix.level} />
        </View>
        <Text style={[text.heading, shared.gap8]}>{mix.name}</Text>
        <Text style={[text.body, shared.gap4]}>{mix.summary}</Text>
        <MixBar preview={split} tints={split.tints} style={shared.gap16} />
        {worstDropLine(mix.history) ? (
          <>
            <Text style={[text.body, shared.gap8]}>{worstDropLine(mix.history)}</Text>
            <Text style={[text.fine, shared.gap4]}>{PAST_NOTE}</Text>
          </>
        ) : null}
        <Button label={`See ${mix.name}`} variant="secondary" onPress={onOpen} style={shared.gap16} />
      </View>
    </Card>
  );
}

/** Until the quiz is taken: a sunk banner that opens it, its way in an ink key on the right. */
function QuizBanner({ profile, guide }: { profile: StockProfile; guide: StockLevels }) {
  const nav = useNav();
  const ask = 'Not sure where to start?';
  const title = 'Take the 2-minute quiz';
  const detail = `Six questions, then Osprey suggests a level for stocks. ${untilQuiz(profile, guide)}`;
  return (
    <Tap
      onPress={() => nav.push({ name: 'stockQuiz' })}
      hoverOverlay={color.inkWash}
      lift
      accessibilityRole="button"
      accessibilityLabel={`${ask} ${title}. ${detail}`}
      style={styles.banner}
    >
      <View style={shared.grow}>
        <Text style={text.label}>{ask}</Text>
        <Text style={[text.heading, shared.gap4]}>{title}</Text>
        <Text style={[text.fine, shared.gap8]}>{detail}</Text>
      </View>
      <View style={styles.key}>
        <Icon name="chevron" color={color.onDisplay} size={20} />
      </View>
    </Tap>
  );
}

/** After the quiz: your stock level, where it came from, what it lets you buy, and the way to change it. */
function LevelCard({ profile: p, guide }: { profile: StockProfile; guide: StockLevels }) {
  const nav = useNav();
  const { cardPad } = useLayout();
  if (p.level === null) return null;
  const tier = tierOf(guide, accessNow(p));
  return (
    <Card style={styles.clip}>
      <View style={{ padding: cardPad }}>
        <LevelReading level={p.level} name={levelName(guide, p.level)} />
        <Text style={[text.fine, shared.gap4]}>{levelSource(p, guide)}</Text>
        <Text style={[text.body, shared.gap8]}>{accessLine(tier)}</Text>
      </View>
      <Row label="Change it in Account" onPress={() => nav.push({ name: 'stockLevel' })} />
      {quizDue(p) ? <Row label="It’s been a year: retake the quiz?" onPress={() => nav.push({ name: 'stockQuiz' })} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  top16: { marginTop: 16 },
  banner: {
    minHeight: 72,
    padding: 16,
    borderRadius: radius.card,
    backgroundColor: color.sunk,
    boxShadow: shadow.inset,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    overflow: 'hidden',
  },
  // A round ink key, like the back key: the banner's way in, without the orange (kept for the screen's one action).
  key: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.ink, alignItems: 'center', justifyContent: 'center' },
});
