import { COIN_NAMES, type AccountMode } from '@osprey/shared';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, StyleSheet, Text, View, type ViewInstance } from 'react-native';

import { Columns, ScreenFrame } from '../components/ScreenFrame';
import { Sheet, SheetActions } from '../components/Sheet';
import { EmptyState, Notice } from '../components/StateView';
import { useToast } from '../components/Toast';
import { TradeDetailsSheet, type WorthNow } from '../components/TradeDetailsSheet';
import { Appear, Button, Card, CoinMark, Led, Meta, MoneyText, Section, Skeleton, Tap, webOnly } from '../components/ui';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER } from '../hooks/motion';
import { usePullToRefresh } from '../hooks/refresh';
import { haptics } from '../lib/haptics';
import { canStartOver, cashMoved, clockTime, freshFillIds, resetFacts, tradeCount, unsoldBuyIds } from '../lib/activity';
import { formatPrice, formatQty, formatSignedPct, formatSignedUsd, formatStarted, formatUsd, readsAsLoss } from '../lib/format';
import { feesPaid, fillNow, groupByDay, sinceStart, type Change } from '../lib/insights';
import { accountValue, DEMO_START_USD, type Fill, type Prices } from '../lib/paper';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { useSession } from '../state/session';
import { color, ease, font, radius, text } from '../theme';

// Every pretend trade, newest first: how practice is going so far, the trades
// themselves, and a way to start the Demo account over. Phones: one column. Content
// 900 or wider: the trades on the left, the summary and the account on the right.

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

/** Content this wide puts the trades beside the summary (as a table once the names fit). */
const TWO_COLUMNS = 900;
/** How long a trade made since Activity was last open stays lit. */
const FRESH_MS = 900;
/** The card's inner corners, so a row's highlight and focus ring follow the card's curve. */
const INNER = radius.card - 1;

const DIALOG = webOnly({ 'aria-haspopup': 'dialog' });

export function ActivityScreen({ mode, onModeChange }: Props) {
  const layout = useLayout();
  const phone = layout.kind === 'phone';
  const twoCols = layout.contentWidth >= TWO_COLUMNS;
  const table = twoCols && tableFits(layout.contentWidth, layout.cardGap, layout.cardPad);
  const { navigate, seenFillCount } = useSession();
  const { account, reset, loadFailed, retryLoad, saveFailures } = useDemo();
  const { quotes, loading: pricesLoading, retry: retryPrices, fetching } = usePrices();
  // Pull to refresh: the prices behind "Now", and the saved account if it didn't open.
  const refresh = usePullToRefresh(() => {
    retryPrices();
    if (loadFailed) retryLoad();
  }, fetching);
  const toast = useToast();
  // Trades made since Activity was last open, read once as it opens (the shell counts
  // them all as seen straight after), so they light up this time only.
  const [fresh] = useState(() => new Set(freshFillIds(account?.fills ?? [], seenFillCount)));
  // The trade whose details are open, and the one the sheet shows (kept while it slides away).
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState<Fill | null>(null);

  const priceMap = useMemo(() => pricesOf(quotes), [quotes]);
  const total = account ? accountValue(account.cash, account.qty, priceMap) : null;
  const since = account && total !== null ? sinceStart(total, account.startUsd) : null;
  // Worked out on every render, not memoised: "Today" must turn into "Yesterday" at midnight.
  const groups = groupByDay(account?.fills ?? []);
  const unsold = useMemo(() => unsoldBuyIds(account?.fills ?? []), [account]);
  // The saved account couldn't be read and nothing was traded since: the blank account in
  // memory says nothing about the saved one, so no first-use invitation and no figures.
  const unread = loadFailed && (account?.fills.length ?? 0) === 0;
  const resettable = canStartOver(account, loadFailed);

  // Starting over: a confirmation that says what goes, with Keep Demo focused first.
  // The facts are read as it opens, so they don't change under it as it closes.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [facts, setFacts] = useState('');
  const keepRef = useRef<ViewInstance>(null);
  // Web: where focus lands after a reset, since Start over is off by then.
  const tryRef = useRef<ViewInstance>(null);
  const didReset = useRef(false);
  // Save failures counted as Reset Demo was pressed, to tell whether the device kept the new account.
  const failuresAtReset = useRef(0);
  const askReset = () => {
    if (!account) return;
    setFacts(resetFacts(account.fills.length, total, { unread: loadFailed, startUsd: DEMO_START_USD }));
    setConfirmOpen(true);
  };
  const keepDemo = () => setConfirmOpen(false);
  const confirmReset = () => {
    haptics.warn();
    failuresAtReset.current = saveFailures;
    reset();
    didReset.current = true;
    setConfirmOpen(false);
  };
  // A toast can't sit above an open sheet, so it waits until the sheet has gone.
  const onConfirmClosed = () => {
    if (!didReset.current) return;
    didReset.current = false;
    // Not kept on the device: the shell's error, with its Try again, stays up instead.
    if (saveFailures > failuresAtReset.current) return;
    toast.show({ text: `Demo reset to ${formatUsd(DEMO_START_USD, 0)}`, tone: 'success' });
  };

  if (mode === 'live') {
    return (
      <ScreenFrame name="Activity" mode={mode} onModeChange={onModeChange}>
        <Section n="01" title="Activity" flush={!phone} meta={<Meta>Live</Meta>}>
          <Card>
            <EmptyState
              icon="activity"
              title="Live activity comes later"
              body="Your pretend trades are in Demo."
              action={{ label: 'Switch to Demo', variant: 'secondary', onPress: () => onModeChange('demo') }}
            />
          </Card>
        </Section>
      </ScreenFrame>
    );
  }

  const fills = account?.fills ?? [];

  const summary = (n: string, flush: boolean) => (
    <Section n={n} title="Demo so far" flush={flush} meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
      <SoFar
        since={unread ? null : since}
        // Waiting on the account, or on the first prices for coins it holds: a skeleton, not a dash.
        loading={!account || (!unread && total === null && pricesLoading)}
        unread={unread}
        fees={account && !unread ? feesPaid(fills) : null}
        cash={account && !unread ? account.cash : null}
        stacked={twoCols}
      />
    </Section>
  );

  let list: ReactNode;
  if (!account) list = <RowsSkeleton table={table} pad={layout.cardPad} />;
  else if (unread) {
    // Not "your log is empty": the saved trades may well be there. The notice above retries.
    list = (
      <Card>
        <EmptyState icon="alert" title="Your trade log didn't load" body="Saved trades stay on this device. Try again above." />
      </Card>
    );
  } else if (fills.length === 0) {
    list = (
      <Card>
        <EmptyState
          icon="activity"
          title="Your trade log starts here"
          body="Every Demo trade lands here with its price and fee, newest first."
          action={{ label: 'Try a trade', onPress: () => navigate('trade') }}
          actionRef={tryRef}
        />
      </Card>
    );
  } else {
    const openFill = (f: Fill) => {
      setShown(f);
      setOpenId(f.id);
    };
    let index = 0;
    list = (
      <Card>
        {table ? <TableHead /> : null}
        {groups.map((g, gi) => (
          <View key={g.label}>
            <Text style={[text.label, styles.day, { paddingHorizontal: layout.cardPad }, gi > 0 && styles.rule]} accessibilityRole="header">
              {g.label}
            </Text>
            {g.fills.map((f, fi) => {
              const last = gi === groups.length - 1 && fi === g.fills.length - 1;
              return (
                <FillRow
                  key={f.id}
                  fill={f}
                  index={index++}
                  first={fi === 0}
                  last={last}
                  fresh={fresh.has(f.id)}
                  now={worthNow(f, unsold, priceMap)}
                  table={table}
                  pad={layout.cardPad}
                  onPress={() => openFill(f)}
                />
              );
            })}
          </View>
        ))}
      </Card>
    );
  }

  const trades = (n: string, flush: boolean) => (
    <Section n={n} title="Trades" flush={flush} meta={!account ? <MetaSkeleton /> : unread ? undefined : <Meta>{tradeCount(fills.length)}</Meta>}>
      {list}
    </Section>
  );

  const demoAccount = (n: string) => (
    <Section
      n={n}
      title="Demo account"
      // Unread: the blank account's start date isn't the saved one's.
      meta={!account ? <MetaSkeleton /> : unread ? undefined : <Meta>{formatStarted(account.startedAt)}</Meta>}
    >
      <Card padded>
        <Text style={text.body}>
          You started with {formatUsd(account?.startUsd ?? DEMO_START_USD, 0)} of pretend money. It stays on this device.
        </Text>
        {/* Off while there is nothing to start over, so a first visit has no destructive action. */}
        <Button label="Start over" variant="ghost" fit disabled={!resettable} onPress={askReset} style={styles.gap16} />
      </Card>
    </Section>
  );

  const keepButton = <Button key="keep" ref={keepRef} label="Keep Demo" variant="ghost" onPress={keepDemo} />;
  const resetButton = <Button key="reset" label="Reset Demo" variant="danger" onPress={confirmReset} />;

  return (
    <ScreenFrame name="Activity" mode={mode} onModeChange={onModeChange} refresh={refresh}>
      <Sheet
        visible={confirmOpen}
        onClose={keepDemo}
        onClosed={onConfirmClosed}
        kind="confirm"
        title="Start Demo over?"
        initialFocusRef={keepRef}
        returnFocusRef={tryRef}
        footer={
          // Side by side on the modal, Keep on the left. Stacked on a phone's sheet, Keep
          // at the bottom, where the thumb rests.
          <SheetActions>{phone ? [resetButton, keepButton] : [keepButton, resetButton]}</SheetActions>
        }
      >
        <Text style={[text.body, styles.ink]}>{facts}</Text>
      </Sheet>
      <TradeDetailsSheet
        fill={shown}
        visible={openId !== null}
        onClose={() => setOpenId(null)}
        now={shown ? worthNow(shown, unsold, priceMap) : null}
      />
      {loadFailed ? (
        <Notice
          tone="error"
          title="Your Demo account didn't open."
          body="Trades you make now aren't saved until it does."
          action={{ label: 'Try again', onPress: retryLoad }}
          style={phone ? styles.noticePhone : styles.noticeWide}
        />
      ) : null}
      {twoCols ? (
        // The trades lead on wide screens, so they take the first number.
        <Columns ratios={[2, 1]} minWidth={TWO_COLUMNS}>
          {trades('01', true)}
          <View>
            {summary('02', true)}
            {demoAccount('03')}
          </View>
        </Columns>
      ) : (
        <>
          {/* Wide screens: the fixed header already gives the page its top space. */}
          {summary('01', !phone)}
          {trades('02', false)}
          {demoAccount('03')}
        </>
      )}
    </ScreenFrame>
  );
}

/** A meta-sized placeholder while the account opens. */
function MetaSkeleton() {
  return <Skeleton width={64} height={12} />;
}

/**
 * How practice is going: the change since the start, big and signed (loss colour when
 * down), and two facts under it: fees paid, so it shows they add up, and cash left.
 * Nothing here counts trades or streaks, or rewards trading more.
 */
function SoFar({
  since,
  loading,
  unread,
  fees,
  cash,
  stacked,
}: {
  since: Change | null;
  loading: boolean;
  /** The saved account couldn't be read: dashes, not the blank account's figures. */
  unread: boolean;
  fees: number | null;
  cash: number | null;
  /** A narrow column: the facts one under another instead of side by side. */
  stacked: boolean;
}) {
  // Coloured as shown, so "$0.00" never reads as a loss.
  const down = since !== null && readsAsLoss(formatSignedUsd(since.changeUsd));
  return (
    <Card padded>
      {/* As tall as the figure's line, so nothing moves when it arrives. */}
      <View style={styles.heroLine}>
        <MoneyText
          value={since?.changeUsd ?? null}
          format={formatSignedUsd}
          style={[text.cash, down && styles.loss]}
          skeleton={loading ? { width: 140, height: 32 } : undefined}
          accessibilityLabel={since ? `${formatSignedUsd(since.changeUsd)} since start` : undefined}
        />
      </View>
      {since ? (
        // Coloured by its own rounding (the rule Trade and Account share), so "0.00%" never shows in the loss colour.
        <Text style={[text.readout, styles.gap4, isDown(since.changePct) && styles.loss]} numberOfLines={1}>
          {`${formatSignedPct(since.changePct, 2)} since start`}
        </Text>
      ) : loading ? (
        <Skeleton width={120} height={12} style={styles.lineSkeleton} />
      ) : (
        <Text style={[text.readout, styles.gap4]}>{unread ? 'Since start: once your account opens' : 'Since start: waiting for prices'}</Text>
      )}
      <View style={[styles.facts, stacked ? styles.factsStack : styles.factsRow]}>
        <Fact label="Fees paid" value={fees} format={(n) => formatUsd(n)} stacked={stacked} loading={loading} />
        <Fact label="Cash left" value={cash} format={(n) => formatUsd(n)} stacked={stacked} loading={loading} />
      </View>
    </Card>
  );
}

function Fact({
  label,
  value,
  format,
  stacked,
  loading,
}: {
  label: string;
  value: number | null;
  format: (n: number) => string;
  stacked: boolean;
  /** A skeleton while there is no value yet; a dash when there won't be one. */
  loading: boolean;
}) {
  return (
    <View style={stacked ? styles.factLine : styles.factCell}>
      <Text style={text.label} numberOfLines={1}>
        {label}
      </Text>
      <View style={[styles.factValue, !stacked && styles.gap4]}>
        <MoneyText
          value={value}
          format={format}
          style={[text.readout, styles.ink]}
          numberOfLines={1}
          skeleton={loading ? { width: 56, height: 12 } : undefined}
        />
      </View>
    </View>
  );
}

/**
 * The list's outline while the account opens, in the shape it will take: a day
 * heading, then three rows (phone rows with the coin's mark, or the wide table's
 * columns under its head), so nothing moves when the trades arrive.
 */
function RowsSkeleton({ table, pad }: { table: boolean; pad: number }) {
  const cell = (width: number, bar: number) => (
    <View style={[styles.skelCell, { width }]}>
      <Skeleton width={bar} height={12} />
    </View>
  );
  return (
    <Card>
      {table ? <TableHead /> : null}
      <View style={[styles.day, { paddingHorizontal: pad }]}>
        <View style={styles.skelLabel}>
          <Skeleton width={48} height={12} />
        </View>
      </View>
      {[0, 1, 2].map((i) =>
        table ? (
          <View key={i} style={[styles.tableRow, { paddingHorizontal: pad }, i > 0 && styles.rule]}>
            <View style={styles.tableCells}>
              <View style={[styles.skelLine, { width: COL.when }]}>
                <Skeleton width={36} height={12} />
              </View>
              <View style={[styles.skelLine, styles.grow]}>
                <Skeleton width={96} height={16} />
              </View>
              {cell(COL.qty, 88)}
              {cell(COL.price, 64)}
              {cell(COL.fee, 40)}
              {cell(COL.cash, 64)}
            </View>
          </View>
        ) : (
          <View key={i} style={[styles.row, { paddingHorizontal: pad }, i > 0 && styles.rule]}>
            <Skeleton width={32} height={32} radius={16} />
            <View style={styles.grow}>
              <View style={[styles.line, styles.skelLine]}>
                <Skeleton width={120} height={16} style={styles.shrink} />
                <Skeleton width={72} height={16} />
              </View>
              <View style={[styles.line, styles.skelLine, styles.gap4]}>
                <Skeleton width={152} height={12} style={styles.shrink} />
                <Skeleton width={36} height={12} />
              </View>
            </View>
          </View>
        ),
      )}
    </Card>
  );
}

/** What a buy's coins are worth now: only while all of them are still held (none sold since) and there is a price. */
function worthNow(fill: Fill, unsold: ReadonlySet<string>, prices: Prices): WorthNow | null {
  const price = prices[fill.coin];
  if (!unsold.has(fill.id) || price === undefined) return null;
  return fillNow(fill, price);
}

/** "Now $497.12 · −0.58%", for a buy whose coins are all still held. */
const nowLine = (now: WorthNow) => `Now ${formatUsd(now.valueUsd)} · ${formatSignedPct(now.changePct, 2)}`;

/** A percent change as shown (two decimals) reads as a loss: the rule every screen shares. */
const isDown = (pct: number) => readsAsLoss(formatSignedPct(pct, 2));

/** Keeps a phrase on one line when its text wraps. */
const nbsp = (s: string) => s.replace(/ /g, '\u00a0');

/** What a screen reader hears for a trade. */
function fillLabel(fill: Fill, now: WorthNow | null): string {
  const parts = [
    `${fill.side === 'buy' ? 'Bought' : 'Sold'} ${formatQty(fill.qty)} ${COIN_NAMES[fill.coin]} at ${formatPrice(fill.price)}`,
    `${formatSignedUsd(cashMoved(fill))} cash`,
    clockTime(fill.at),
  ];
  if (now) parts.push(`now worth ${formatUsd(now.valueUsd)}, ${formatSignedPct(now.changePct, 2)}`);
  return parts.join(', ');
}

/** Lights a new trade's row in sunk, fading to nothing over 900 ms, once. */
function FreshWash({ style }: { style?: object | false }) {
  const [t] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const a = Animated.timing(t, { toValue: 0, duration: FRESH_MS, easing: ease.inOut, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [t]);
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.fresh, style || null, { opacity: t }]} />;
}

/** Column widths of the wide table; Trade takes what is left. */
const COL = { when: 44, qty: 120, price: 88, fee: 64, cash: 96 } as const;
const COL_GAP = 12;
/** The Trade column's least width: the longest name, "Bought AVAX", is about 100. */
const MIN_TRADE = 104;

/**
 * Whether the table's names fit in the trades' column (2 of 3, beside the summary),
 * worked out from that column's width: its card's border and padding, then the fixed
 * columns and the gaps between all six. Below that, the trades keep their phone rows.
 */
function tableFits(contentWidth: number, cardGap: number, cardPad: number): boolean {
  const column = ((contentWidth - cardGap) * 2) / 3;
  const fixed = Object.values(COL).reduce((sum, w) => sum + w, 0) + 5 * COL_GAP;
  return column - 2 - 2 * cardPad - fixed >= MIN_TRADE;
}

/** The wide table's column names. */
function TableHead() {
  const { cardPad } = useLayout();
  const head = (label: string, width?: number) => (
    <Text style={[text.label, width ? [styles.num, { width }] : styles.grow]} numberOfLines={1}>
      {label}
    </Text>
  );
  return (
    <View style={[styles.tableHead, { paddingHorizontal: cardPad }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Text style={[text.label, { width: COL.when }]}>When</Text>
      {head('Trade')}
      {head('Qty', COL.qty)}
      {head('Price', COL.price)}
      {head('Fee', COL.fee)}
      {head('Cash', COL.cash)}
    </View>
  );
}

/**
 * One trade. Phones: the coin's mark, "Bought BTC" and the cash it moved, the amount
 * and price with the time, and for a buy still held what it is worth now. Wide: a
 * table row at least 48 tall, with the same "Now" line under the name. Either opens
 * the trade's details.
 */
function FillRow({
  fill,
  index,
  first,
  last,
  fresh,
  now,
  table,
  pad,
  onPress,
}: {
  fill: Fill;
  index: number;
  /** First under its day heading: no rule above. */
  first: boolean;
  /** Last in the card: rounded bottom corners. */
  last: boolean;
  fresh: boolean;
  now: WorthNow | null;
  table: boolean;
  pad: number;
  onPress: () => void;
}) {
  const lead = `${fill.side === 'buy' ? 'Bought' : 'Sold'} ${fill.coin}`;
  const cash = formatSignedUsd(cashMoved(fill));
  const qty = `${formatQty(fill.qty)} ${fill.coin}`;
  const corner = last && styles.lastRow;
  return (
    <Appear index={index} style={!first && styles.rule}>
      {fresh ? <FreshWash style={corner} /> : null}
      <Tap
        feedback="highlight"
        insetRing
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={fillLabel(fill, now)}
        accessibilityHint="Opens trade details"
        {...DIALOG}
        style={[table ? styles.tableRow : styles.row, { paddingHorizontal: pad }, corner]}
      >
        {table ? (
          <>
            <View style={styles.tableCells}>
              <Text style={[text.readout, { width: COL.when }]}>{clockTime(fill.at)}</Text>
              <Text style={[text.name, styles.grow]} numberOfLines={1}>
                {lead}
              </Text>
              <Text style={[styles.cell, { width: COL.qty }]} numberOfLines={1}>
                {qty}
              </Text>
              <Text style={[styles.cell, { width: COL.price }]} numberOfLines={1}>
                {formatPrice(fill.price)}
              </Text>
              <Text style={[styles.cell, { width: COL.fee }]} numberOfLines={1}>
                {formatUsd(fill.fee)}
              </Text>
              <Text style={[styles.cell, styles.cellStrong, { width: COL.cash }]} numberOfLines={1}>
                {cash}
              </Text>
            </View>
            {now ? (
              // Under the name, free to run on under Qty and Price, which this line leaves empty.
              <Text style={[text.readout, styles.tableNow, isDown(now.changePct) && styles.loss]} numberOfLines={1}>
                {nowLine(now)}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <CoinMark coin={fill.coin} size={32} />
            <View style={styles.grow}>
              <View style={styles.line}>
                <Text style={[text.name, styles.shrink]} numberOfLines={1}>
                  {lead}
                </Text>
                <Text style={text.number} numberOfLines={1}>
                  {cash}
                </Text>
              </View>
              {/* Wraps on narrow phones rather than cutting the price: "0.0951 BTC" over "at $105,234.56". */}
              <View style={[styles.line, styles.detailLine, styles.gap4]}>
                <Text style={[text.fine, styles.shrink]} numberOfLines={2}>
                  {`${nbsp(qty)} ${nbsp(`at ${formatPrice(fill.price)}`)}`}
                </Text>
                <Text style={[text.small, styles.time]}>{clockTime(fill.at)}</Text>
              </View>
              {now ? (
                <Text style={[text.readout, styles.gap4, isDown(now.changePct) && styles.loss]} numberOfLines={1}>
                  {nowLine(now)}
                </Text>
              ) : null}
            </View>
          </>
        )}
      </Tap>
    </Appear>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1, minWidth: 0 },
  end: { alignItems: 'flex-end' },
  ink: { color: color.ink },
  loss: { color: color.loss },
  noticePhone: { marginTop: 16 },
  noticeWide: { marginBottom: 24 },
  heroLine: { minHeight: 40, justifyContent: 'center' },
  factValue: { minHeight: 16, justifyContent: 'center' },
  lineSkeleton: { marginTop: 6, marginBottom: 2 },
  facts: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  factsRow: { flexDirection: 'row', gap: 12 },
  factsStack: { gap: 8 },
  factCell: { flex: 1, minWidth: 0 },
  factLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 20 },
  shrink: { flexShrink: 1, minWidth: 0 },
  row: { minHeight: 64, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  lastRow: { borderBottomLeftRadius: INNER, borderBottomRightRadius: INNER },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  // Level with the first line of the detail beside it, also when that wraps to two.
  detailLine: { alignItems: 'flex-start' },
  time: { lineHeight: 20, fontVariant: ['tabular-nums'] },
  day: { paddingTop: 16, paddingBottom: 4 },
  fresh: { backgroundColor: color.sunk },
  skelLine: { height: 20, justifyContent: 'center' },
  skelLabel: { height: 16, justifyContent: 'center' },
  skelCell: { height: 20, justifyContent: 'center', alignItems: 'flex-end' },
  tableHead: { height: 40, flexDirection: 'row', alignItems: 'center', gap: COL_GAP, borderBottomWidth: 1, borderBottomColor: color.line },
  tableRow: { minHeight: 48, paddingVertical: 8, justifyContent: 'center' },
  tableCells: { flexDirection: 'row', alignItems: 'center', gap: COL_GAP },
  tableNow: { marginTop: 4, marginLeft: COL.when + COL_GAP },
  num: { textAlign: 'right' },
  cell: { ...text.readout, color: color.ink, textAlign: 'right' },
  cellStrong: { fontFamily: font.monoMedium },
});
