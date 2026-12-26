import type { StockMix, StockSubscription } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { useStockMixes, useStockSubscriptions } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Empty, Loaded, Row, Section } from '../../components/ui';
import { formatPct } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { StockRunMoney } from './MoneyCard';
import { GoodToKnow, LevelTag, MixBar, shared } from './parts';
import { StrategySkeleton } from './skeletons';
import { fallText, lossLimitText, OSPREY_PROTECTION, PART_NAMES, PAST_NOTE, PLACEHOLDER_NOTE, splitPreview, stockMixDoes, worstDropLine } from './stockMixes';
import { StockStartForm } from './StockStartScreen';
import { WhatItDoes } from './WhatItDoes';

/**
 * One of Osprey's stock mixes, on one page: what it does, how much, its loss limit and how it trades, then what to know,
 * what it holds, gain protection, its past and costs, and Make it mine. While you run it, yours stands where the form
 * would be. No history figure: these mixes have no tested history until the lab's study.
 */
export function StockMixScreen({ slug }: { slug: string }) {
  const nav = useNav();
  const mixes = useStockMixes();
  const runs = useStockSubscriptions();
  const mix = mixes.data?.find((m) => m.slug === slug);
  const mine = runs.data?.find((r) => r.mix === slug && r.status !== 'stopped');

  if (!mix) {
    return (
      <ScreenFrame title="Stock mix">
        <Loaded q={mixes} label="Loading the mix" skeleton={<StrategySkeleton />}>
          {() => <Empty title="We don’t have that stock mix" body="It may have been renamed. The stock mixes are under Strategies." action={{ label: 'Back', onPress: nav.back }} />}
        </Loaded>
      </ScreenFrame>
    );
  }

  const split = splitPreview(mix.holdings);
  const does = <WhatItDoes summary={stockMixDoes(mix.holdings, mix.settings)} picture={<MixBar dark preview={split} tints={split.tints} />} style={shared.gap16} />;
  if (mine) {
    return (
      <ScreenFrame title={mix.name} pinned={<Button label={`Open your ${mix.name}`} variant="primary" onPress={() => nav.push({ name: 'stockRun', id: mine.id })} />}>
        {does}
        <Section n="01" title="Your money in it">
          <StockRunMoney run={mine} />
        </Section>
        <About mix={mix} mine={mine} from={2} />
      </ScreenFrame>
    );
  }
  return (
    <StockStartForm
      slug={mix.slug}
      name={mix.name}
      title={mix.name}
      budget={mix.lossLimitPct}
      does={does}
      // Until your mixes are read, it can't know whether you already run this one.
      blocked={runs.data ? null : runs.error ? `Can't check your stock mixes: ${runs.error.message}` : 'Checking your stock mixes…'}
    >
      {(amount, from) => <About mix={mix} from={from} amount={amount} />}
    </StockStartForm>
  );
}

/** What to know about an Osprey stock mix. `from`: its first section's number; `mine`: the one you run; `amount`: what's typed, for Make it mine. */
function About({ mix, mine, from, amount }: { mix: StockMix; mine?: StockSubscription; from: number; amount?: string }) {
  const nav = useNav();
  let section = from;
  const n = () => String(section++).padStart(2, '0');
  return (
    <>
      <Section n={n()} title="Good to know">
        <GoodToKnow risks={mix.risks} howItWorks={mix.howItWorks}>
          <View style={styles.about}>
            <LevelTag level={mix.level} />
            <Text style={[text.body, shared.gap8]}>{mix.summary}</Text>
            {worstDropLine(mix.history) ? <Text style={[text.body, shared.gap8]}>{worstDropLine(mix.history)}</Text> : null}
            {mix.placeholder ? <Text style={[text.fine, shared.gap8]}>{PLACEHOLDER_NOTE}</Text> : null}
          </View>
        </GoodToKnow>
      </Section>

      <Section n={n()} title="Holdings">
        <Card style={styles.clip}>
          {mix.holdings.map((h, i) => (
            <Row key={h.symbol} first={i === 0} label={h.name} detail={`${h.symbol} · ${PART_NAMES[h.part]}`} value={formatPct(h.pct)} />
          ))}
        </Card>
      </Section>

      <Section n={n()} title="Gain protection" hint={<Hint id="gainProtection" />}>
        <Card padded>
          <Text style={text.body}>{OSPREY_PROTECTION}</Text>
        </Card>
      </Section>

      {mix.history ? (
        <Section n={n()} title={`In the past, ${mix.history.from}–${mix.history.to}`}>
          <Card style={styles.clip}>
            {mix.history.falls.map((f, i) => (
              <Row key={f.name} first={i === 0} label={`${f.name} drop`} detail={`S&P 500: ${fallText(f.sp500Pct)}`} value={fallText(f.pct)} />
            ))}
            <Row label="Worst fall" detail="From a high, in any month" value={fallText(mix.history.worstFallPct)} />
            <Row label="A bad stretch" detail="Its worst fall in 1 of 20 simulated histories" value={fallText(mix.history.badStretchPct)} />
            <Row label="Return a year" detail={`After costs. S&P 500: ${formatPct(mix.history.sp500ReturnPct, 1)}`} value={formatPct(mix.history.returnPct, 1)} />
            <Row label="Trades" detail="Times a year it traded back to its shares" value={String(mix.history.tradesPerYear)} />
          </Card>
          <Text style={[text.fine, shared.gap8]}>{PAST_NOTE}</Text>
        </Section>
      ) : null}

      <Section n={n()} title={mine ? 'Costs and limits' : 'Costs'}>
        <Card style={styles.clip}>
          <Row first label="Benchmark" detail="What it's measured against" value={mix.benchmark === 'SPY' ? 'S&P 500 (SPY)' : mix.benchmark} />
          <Row label="Costs" detail="No commission from Osprey" value="$0" />
          {mine ? <Row label="Loss limit" detail={lossLimitText(mine.lossLimitPct)} value={formatPct(mine.lossLimitPct)} /> : null}
        </Card>
      </Section>

      <Section n={n()} title="Make it mine">
        <Card padded>
          <Text style={text.body}>Copies this mix into Your own stock mix, to change its holdings and test it on real past prices.</Text>
          <Button label="Make it mine" variant="secondary" onPress={() => nav.push({ name: 'stockBuild', from: mix.slug, amount })} style={shared.gap16} />
        </Card>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  about: { marginBottom: 16 },
});
