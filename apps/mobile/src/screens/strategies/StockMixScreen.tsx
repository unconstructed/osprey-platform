import { StyleSheet, Text, View } from 'react-native';

import { useStockAccount, useStockMixes, useStockSubscriptions } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Details, Empty, Loaded, Row, Section } from '../../components/ui';
import { formatPct } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { LevelTag, Lines, MixBar, shared } from './parts';
import { StrategySkeleton } from './skeletons';
import { fallText, lossLimitText, OSPREY_PROTECTION, PART_NAMES, PAST_NOTE, PLACEHOLDER_NOTE, splitPreview, splitText, worstDropLine } from './stockMixes';

/**
 * One of Osprey's stock mixes: what it holds, how it trades, gain protection, risks, its benchmark, costs and loss
 * limit, then Start or Make it mine. No history figure: these mixes have no tested history until the lab's study.
 */
export function StockMixScreen({ slug }: { slug: string }) {
  const nav = useNav();
  const mixes = useStockMixes();
  const account = useStockAccount();
  const runs = useStockSubscriptions();
  const mix = mixes.data?.find((m) => m.slug === slug);
  const mine = runs.data?.find((r) => r.mix === slug && r.status !== 'stopped');
  const split = splitPreview(mix?.holdings ?? []);

  // The screen's one action, in the thumb zone: start it, or open the one you run. Until your mixes are read, it
  // can't know which: Start waits (and says why when they couldn't be read).
  const pinned = !mix ? undefined : runs.data === undefined ? (
    <Button label={`Start ${mix.name}`} variant="primary" onPress={() => undefined} disabledReason={runs.error ? `Can't check your stock mixes: ${runs.error.message}` : 'Checking your stock mixes…'} />
  ) : mine ? (
    <Button label={`Open your ${mix.name}`} variant="primary" onPress={() => nav.push({ name: 'stockRun', id: mine.id })} />
  ) : (
    <Button label={`Start ${mix.name}`} variant="primary" onPress={() => nav.push({ name: 'stockStart', mix: mix.slug })} />
  );

  return (
    <ScreenFrame title={mix?.name ?? 'Stock mix'} pinned={pinned}>
      <Loaded q={mixes} label="Loading the mix" skeleton={<StrategySkeleton />}>
        {() =>
          !mix ? (
            <Empty title="We don’t have that stock mix" body="It may have been renamed. The stock mixes are under Strategies, Stocks." action={{ label: 'Back', onPress: nav.back }} />
          ) : (
            <>
              <Section n="01" title="Mix">
                <Card padded>
                  <LevelTag level={mix.level} />
                  <Text style={[text.title, shared.gap8]}>{mix.name}</Text>
                  <Text style={[text.body, shared.gap8]}>{mix.summary}</Text>
                  <MixBar preview={split} tints={split.tints} style={shared.gap16} />
                  <Text style={[text.body, shared.gap8, shared.ink]}>{splitText(mix.holdings)}</Text>
                  {worstDropLine(mix.history) ? <Text style={[text.body, shared.gap8]}>{worstDropLine(mix.history)}</Text> : null}
                  {mix.placeholder ? <Text style={[text.fine, shared.gap8]}>{PLACEHOLDER_NOTE}</Text> : null}
                </Card>
              </Section>

              <Section n="02" title="How it works">
                <Card padded>
                  <Lines items={mix.howItWorks} />
                </Card>
              </Section>

              <Section n="03" title="Holdings">
                <Card style={styles.clip}>
                  {mix.holdings.map((h, i) => (
                    <Row key={h.symbol} first={i === 0} label={h.name} detail={`${h.symbol} · ${PART_NAMES[h.part]}`} value={formatPct(h.pct)} />
                  ))}
                </Card>
              </Section>

              <Section n="04" title="Gain protection" hint={<Hint id="gainProtection" />}>
                <Card padded>
                  <Text style={text.body}>{OSPREY_PROTECTION}</Text>
                </Card>
              </Section>

              {mix.history ? (
                <Section n="05" title={`In the past, ${mix.history.from}–${mix.history.to}`}>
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

              <Section n={mix.history ? '06' : '05'} title="Risks">
                <Card padded>
                  {/* The main risk always shows; the rest fold away. */}
                  <Lines items={mix.risks.slice(0, 1)} />
                  {mix.risks.length > 1 ? (
                    <Details label={`${mix.risks.length - 1} more ${mix.risks.length === 2 ? 'risk' : 'risks'}`} style={shared.gap8}>
                      <Lines items={mix.risks.slice(1)} />
                    </Details>
                  ) : null}
                </Card>
              </Section>

              <Section n={mix.history ? '07' : '06'} title="Costs and limits">
                <Card style={styles.clip}>
                  <Row first label="Benchmark" detail="What it's measured against" value={mix.benchmark === 'SPY' ? 'S&P 500 (SPY)' : mix.benchmark} />
                  <Row label="Costs" detail={isReal(account.data?.owner) ? 'No commission at Alpaca' : 'No commission (Alpaca paper)'} value="$0" />
                  <Row label="Loss limit" detail={lossLimitText(mix.lossLimitPct)} value={formatPct(mix.lossLimitPct)} />
                </Card>
              </Section>

              <Section n={mix.history ? '08' : '07'} title={mine ? 'Yours' : 'Start it'}>
                <Card padded>
                  <Text style={text.body}>
                    {mine
                      ? `You’re running ${mix.name}. Open it to see what it holds now and when it next checks its mix.`
                      : 'Keep some stock cash for it and start. Its first trades come after the market opens, about 30 minutes in.'}
                  </Text>
                  <View style={shared.gap16}>
                    <Button label="Make it mine" variant="secondary" onPress={() => nav.push({ name: 'stockBuild', from: mix.slug })} />
                  </View>
                  <Text style={[text.fine, shared.gap8]}>Copies this mix into Your own stock mix, to change its holdings and test it on real past prices.</Text>
                </Card>
              </Section>
            </>
          )
        }
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
