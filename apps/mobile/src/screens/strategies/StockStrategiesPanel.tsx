import type { StockLevels, StockMix, StockProfile, StockSubscription } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import {
  useRun,
  useStockAccount,
  useStockLevels,
  useStockMixes,
  useStockProfile,
  useStockRebalances,
  useStockRules,
  useStockSubscriptions,
  useWaitingRebalances,
  type ApiKey,
} from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ModeBar } from '../../components/ModeBar';
import { Button, Card, Led, Loaded, Meta, RealMoneyBadge, RealMoneyNote, Row, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessLine, accessNow, levelName, levelSource, quizDue, tierOf, untilQuiz } from '../trade/access';
import { StocksOff } from '../trade/StocksPanel';
import { stocksBlocked } from '../trade/stocks';
import { ruleBuys } from './logic';
import { LevelReading, LevelTag, MixBar, MODE_NAMES, shared } from './parts';
import { mixForLevel, PAST_NOTE, PLACEHOLDER_NOTE, runStatusText, splitPreview, splitText, worstDropLine } from './stockMixes';
import { ruleRowValue, ruleStatusText } from './stockRules';
import { AFTER_RULE_CHANGE } from './StockRuleNewScreen';

// The Strategies tab's Stocks side: your stock level (or the quiz, until it is taken), the stock mixes you run, the
// mix suggested for your level, Osprey's five stock mixes, Your own stock mix (docs/stocks-plan.md section 5) and your
// stock rules (section 7). Its sections number from 01, like Trade's StocksPanel. With stocks off (no Alpaca key on
// the server) the level and Osprey's mixes still show; "Stocks aren't switched on yet" takes the place of the running
// mixes, the builder and the rules. With real money on (the owner only) REAL MONEY heads the panel, and each mix or
// rule that runs with real money carries the badge.

export function StockStrategiesPanel() {
  const nav = useNav();
  const { me } = useSession();
  const { run } = useRun();
  const stocks = useStockAccount();
  const profile = useStockProfile();
  const guide = useStockLevels();
  const mixes = useStockMixes();
  const runs = useStockSubscriptions();
  const rules = useStockRules();
  const waiting = useWaitingRebalances();
  const rebalances = useStockRebalances();
  const off = stocksBlocked(stocks.error);
  const live = runs.data?.filter((r) => r.status !== 'stopped') ?? [];
  const liveRules = rules.data?.filter((r) => r.status !== 'stopped') ?? [];
  // Shown while you run a mix, and when your mixes couldn't be read (never hidden as if there were none).
  const showRunning = !off && (live.length > 0 || (runs.data === undefined && !!runs.error));
  const placing = new Set(rebalances.data?.filter((r) => r.status === 'placing').map((r) => r.subscriptionId));
  const suggested = mixForLevel(mixes.data, profile.data?.level ?? null);
  // Mixes' and rules' trades waiting for your OK: under the running mixes, or under the rules when no mix runs.
  const nWaiting = waiting.data?.length ?? 0;
  const review = nWaiting ? (
    <Button label={`Review ${nWaiting === 1 ? 'the trade' : `${nWaiting} waiting trades`}`} variant="secondary" onPress={() => nav.push({ name: 'approvals' })} style={shared.gap8} />
  ) : null;
  let section = 0;
  const n = () => String(++section).padStart(2, '0');
  return (
    <>
      {isReal(stocks.data?.owner) ? (
        <RealMoneyNote body="Real money is on: new stock mixes and rules use real dollars in your Alpaca account." style={styles.top16} />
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

      {showRunning ? (
        <Section
          n={n()}
          title="Running"
          meta={
            live.length ? (
              <Meta led={<Led on={!me.pause.paused} tint={me.pause.paused ? color.loss : color.accent} />}>{`${live.length} ${live.length === 1 ? 'mix' : 'mixes'}`}</Meta>
            ) : undefined
          }
        >
          <Loaded q={runs} label="Loading your stock mixes">
            {() => (
              <Card style={styles.clip}>
                {live.map((r, i) => (
                  <RunRow
                    key={r.id}
                    name={r.name}
                    mode={r.mode}
                    active={r.status === 'active'}
                    real={isReal(r.owner)}
                    first={i === 0}
                    status={runStatusText(r, { allPaused: me.pause.paused, placing: placing.has(r.id) })}
                    value={mixValue(r)}
                    onPress={() => nav.push({ name: 'stockRun', id: r.id })}
                    onMode={(mode) => run(() => api.updateStockMix(r.id, { mode }), { invalidates: AFTER_MIX_CHANGE })}
                  />
                ))}
              </Card>
            )}
          </Loaded>
          {review}
        </Section>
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
        <Section n={n()} title="Your stock rules" hint={<Hint id="stockRules" />}>
          {rules.error && rules.data === undefined ? <Text style={[text.body, styles.bottom8]}>{`Can’t load your stock rules: ${rules.error.message}`}</Text> : null}
          <Card style={styles.clip}>
            {liveRules.map((r, i) => (
              <RunRow
                key={r.id}
                name={r.name}
                mode={r.mode}
                active={r.status === 'active'}
                real={isReal(r.owner)}
                first={i === 0}
                status={ruleStatusText(r, { allPaused: me.pause.paused, placing: placing.has(r.id) })}
                value={ruleRowValue(r, ruleBuys(r.template))}
                onPress={() => nav.push({ name: 'stockRule', id: r.id })}
                onMode={(mode) => run(() => api.updateStockRule(r.id, { mode }), { invalidates: AFTER_RULE_CHANGE })}
              />
            ))}
            <Row
              first={!liveRules.length}
              label="Make a stock rule"
              detail="Buy a dip, a fast drop or your price, each with a stop-loss. Or take profit and trail a stop on shares you hold."
              onPress={() => nav.push({ name: 'stockRuleNew' })}
            />
          </Card>
          {showRunning ? null : review}
        </Section>
      )}
    </>
  );
}

const AFTER_MIX_CHANGE: ApiKey[] = ['stockSubscriptions', 'stockRebalances', 'stocks', 'activity', 'inbox'];

type RowValue = { top: string | null; bottom: string; loss: boolean };

/** A running mix's value and its change on the money kept for it ("kept for it" while a price is missing). */
function mixValue(run: StockSubscription): RowValue {
  const value = run.valueUsd;
  const change = value !== null ? formatSignedUsd(value - run.allocationUsd) : null;
  return { top: formatUsd(value ?? run.allocationUsd), bottom: change ?? 'kept for it', loss: change !== null && readsAsLoss(change) };
}

/** One running stock mix or rule: a light (orange while it runs), its name and status (REAL MONEY under it when it
 * runs with real money), and on the right its value and change (a rule that only sells: "Your shares"). */
function RunRow({
  name,
  mode,
  active,
  real,
  first,
  status,
  value,
  onPress,
  onMode,
}: {
  name: string;
  mode: StockSubscription['mode'];
  active: boolean;
  real: boolean;
  first: boolean;
  status: string;
  value: RowValue;
  onPress: () => void;
  onMode: (mode: StockSubscription['mode']) => Promise<unknown>;
}) {
  const on = active && !status.startsWith('On hold');
  return (
    <View style={!first && styles.rule}>
      <Tap
        onPress={onPress}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={[name, real ? 'real money' : null, status, MODE_NAMES[mode], value.top, value.bottom].filter(Boolean).join(', ')}
        style={styles.runRow}
      >
        <View style={styles.runLed}>
          <Led on={on} tint={color.accent} />
        </View>
        <View style={shared.grow}>
          <Text style={text.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={[text.fine, shared.gap4]} numberOfLines={2}>{status}</Text>
          {real ? <RealMoneyBadge style={shared.gap4} /> : null}
        </View>
        <View style={styles.runRight}>
          {value.top !== null ? <Text style={text.number}>{value.top}</Text> : null}
          <Text style={[text.readout, value.top !== null && shared.gap4, value.loss && shared.loss]}>{value.bottom}</Text>
        </View>
        <Icon name="chevron" color={color.ink2} size={20} />
      </Tap>
      <ModeBar mode={mode} name={name} onChange={onMode} />
    </View>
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
  bottom8: { marginBottom: 8 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  runRow: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  runLed: { width: 8, alignItems: 'center' },
  runRight: { alignItems: 'flex-end' },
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
