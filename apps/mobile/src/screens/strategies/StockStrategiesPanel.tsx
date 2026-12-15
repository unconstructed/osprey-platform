import type { StockLevels, StockProfile } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { Card, Empty, Loaded, Row, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { useNav } from '../../nav/nav';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessLine, accessNow, godModeNow, godModeText, levelName, levelSource, quizDue, tierOf, untilQuiz } from '../trade/access';
import { StocksOff } from '../trade/StocksPanel';
import { stocksAreOff } from '../trade/stocks';
import { LevelReading, shared } from './parts';

// The Strategies tab's Stocks side: your stock level (or the quiz, until it is taken) and, from step 4 of
// docs/stocks-plan.md, Osprey's stock mixes. Its sections number from 01, like Trade's StocksPanel.

export function StockStrategiesPanel() {
  const stocks = useStockAccount();
  const profile = useStockProfile();
  const guide = useStockLevels();
  if (stocksAreOff(stocks.error)) return <StocksOff />;
  return (
    <>
      <Section n="01" title="Your level" hint={<Hint id="stockLevel" />}>
        <Loaded q={profile} label="Loading your stock level" skeleton={<RowsSkeleton label="Loading your stock level" rows={1} rowHeight={88} />}>
          {(p) => (
            <Loaded q={guide} label="Loading your stock level" skeleton={<RowsSkeleton label="Loading your stock level" rows={1} rowHeight={88} />}>
              {(g) => (p.level === null ? <QuizBanner profile={p} guide={g} /> : <LevelCard profile={p} guide={g} />)}
            </Loaded>
          )}
        </Loaded>
      </Section>

      <Section n="02" title="Osprey stock mixes">
        <Empty title="No stock mixes yet" body="Osprey’s stock mixes show up here once the lab offers them. You can buy funds and stocks by hand in Trade." />
      </Section>
    </>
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
        {godModeNow(p.godMode) === 'waiting' ? <Text style={[text.fine, shared.gap8]}>{godModeText(p.godMode)}</Text> : null}
      </View>
      <Row label="Change it in Account" onPress={() => nav.push({ name: 'stockLevel' })} />
      {quizDue(p) ? <Row label="It’s been a year: retake the quiz?" onPress={() => nav.push({ name: 'stockQuiz' })} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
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
