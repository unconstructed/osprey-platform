import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { useStockMixes, useStockSubscriptions } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Details, Empty, Loaded, Row, Section } from '../../components/ui';
import { formatPct } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { StockMoney } from './HowMuch';
import { StockRunMoney } from './MoneyCard';
import { parseNumber } from './logic';
import { LevelTag, Lines, MixBar, shared, StockLossTile } from './parts';
import { StrategySkeleton } from './skeletons';
import { fallText, lossLimitText, OSPREY_PROTECTION, PART_NAMES, PAST_NOTE, PLACEHOLDER_NOTE, splitPreview, STOCK_LOSS_PROBLEM, STOCK_LOSS_RANGE, stockMixDoes, worstDropLine } from './stockMixes';
import { Tiles } from './tiles';
import { WhatItDoes } from './WhatItDoes';

/**
 * One of Osprey's stock mixes: how much, its loss limit, what it holds, how it trades, gain protection, risks, its
 * benchmark and costs, then Start or Make it mine. No history figure: these mixes have no tested history until the lab's study.
 */
export function StockMixScreen({ slug }: { slug: string }) {
  const nav = useNav();
  const mixes = useStockMixes();
  const runs = useStockSubscriptions();
  const mix = mixes.data?.find((m) => m.slug === slug);
  const mine = runs.data?.find((r) => r.mix === slug && r.status !== 'stopped');
  const split = splitPreview(mix?.holdings ?? []);
  const [amount, setAmount] = useState('');
  const [loss, setLoss] = useState<string | null>(null); // null: the mix's own loss limit
  const lossShown = loss ?? String(mix?.lossLimitPct ?? '');
  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  // The screen's one action, in the thumb zone: start it, or open the one you run. Until your mixes are read, it
  // can't know which: Start waits (and says why when they couldn't be read).
  const pinned = !mix ? undefined : runs.data === undefined ? (
    <Button label={`Start ${mix.name}`} variant="primary" onPress={() => undefined} disabledReason={runs.error ? `Can't check your stock mixes: ${runs.error.message}` : 'Checking your stock mixes…'} />
  ) : mine ? (
    <Button label={`Open your ${mix.name}`} variant="primary" onPress={() => nav.push({ name: 'stockRun', id: mine.id })} />
  ) : (
    <Button label={`Start ${mix.name}`} variant="primary" onPress={() => nav.push({ name: 'stockStart', mix: mix.slug, amount, loss: loss ?? undefined })} disabledReason={parseNumber(lossShown, STOCK_LOSS_RANGE) === null ? STOCK_LOSS_PROBLEM : null} />
  );

  return (
    <ScreenFrame title={mix?.name ?? 'Stock mix'} pinned={pinned}>
      <Loaded q={mixes} label="Loading the mix" skeleton={<StrategySkeleton />}>
        {() =>
          !mix ? (
            <Empty title="We don’t have that stock mix" body="It may have been renamed. The stock mixes are under Strategies." action={{ label: 'Back', onPress: nav.back }} />
          ) : (
            <>
              <WhatItDoes
                summary={stockMixDoes(mix.holdings, mix.settings)}
                picture={<MixBar dark preview={split} tints={split.tints} />}
                style={shared.gap16}
              />

              {/* Its money comes first: how much to put in, or what's in the one you run. */}
              {mine ? (
                <Section n={n()} title="Your money in it">
                  <StockRunMoney run={mine} />
                </Section>
              ) : (
                <StockMoney n={n()} value={amount} onChange={setAmount} />
              )}

              <Section n={n()} title="Mix">
                <Card padded>
                  <LevelTag level={mix.level} />
                  <Text style={[text.title, shared.gap8]}>{mix.name}</Text>
                  <Text style={[text.body, shared.gap8]}>{mix.summary}</Text>
                  {worstDropLine(mix.history) ? <Text style={[text.body, shared.gap8]}>{worstDropLine(mix.history)}</Text> : null}
                  {mix.placeholder ? <Text style={[text.fine, shared.gap8]}>{PLACEHOLDER_NOTE}</Text> : null}
                </Card>
              </Section>

              {mine ? null : (
                <Section n={n()} title="Settings">
                  <Tiles>
                    <StockLossTile value={lossShown} onChange={setLoss} suggested={mix.lossLimitPct} />
                  </Tiles>
                </Section>
              )}

              <Section n={n()} title="How it works">
                <Card padded>
                  <Lines items={mix.howItWorks} />
                </Card>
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

              <Section n={n()} title="Risks">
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

              <Section n={n()} title={mine ? 'Costs and limits' : 'Costs'}>
                <Card style={styles.clip}>
                  <Row first label="Benchmark" detail="What it's measured against" value={mix.benchmark === 'SPY' ? 'S&P 500 (SPY)' : mix.benchmark} />
                  <Row label="Costs" detail="No commission at Alpaca" value="$0" />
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
          )
        }
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
