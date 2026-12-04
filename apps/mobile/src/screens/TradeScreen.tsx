import { TRADE_COINS, type AccountMode, type TradeCoin } from '@osprey/shared';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { CoinRows, CoinTiles, type CoinItem } from '../components/CoinList';
import { OrderSheet } from '../components/OrderSheet';
import { ScreenFrame } from '../components/ScreenFrame';
import { Notice } from '../components/StateView';
import { Button, Card, Led, Meta, MoneyText, Section, Skeleton } from '../components/ui';
import { useLayout } from '../hooks/layout';
import { formatAgo, formatSignedPct, formatSignedUsd, formatUsd } from '../lib/format';
import { marketPulse, sinceBought, sinceStart, type Change } from '../lib/insights';
import { FEE_PCT, pulseText } from '../lib/order';
import { accountValue, holdingsOf } from '../lib/paper';
import { useDemo } from '../state/demo';
import { pricesOf, STALE_MS, usePrices } from '../state/prices';
import { useSession } from '../state/session';
import { coinTints, color, size, text } from '../theme';

// Buy and sell any coin with pretend money at the live price: what you have, the
// coins you hold, then every coin. A coin opens its order sheet (a drawer on wide
// screens). Live trades come later.

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

/** Phones show this many of "All coins" until "Show N more". */
const FOLD = 5;
/** Content this wide has room for the fee note beside the figures; narrower, it goes under them. */
const HELPER_BESIDE = 880;

export function TradeScreen({ mode, onModeChange }: Props) {
  const layout = useLayout();
  const phone = layout.kind === 'phone';
  const { navigate } = useSession();
  const prices = usePrices();
  const { quotes, loading } = prices;
  const offline = prices.offline || prices.browserOffline;
  const { account } = useDemo();

  // The open coin, and the one the sheet shows (kept while it slides away).
  const [open, setOpen] = useState<TradeCoin | null>(null);
  const [shown, setShown] = useState<TradeCoin | null>(null);
  const [expanded, setExpanded] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);

  const priceMap = useMemo(() => pricesOf(quotes), [quotes]);
  const total = account ? accountValue(account.cash, account.qty, priceMap) : null;
  const since = account && total !== null ? sinceStart(total, account.startUsd) : null;

  const { mine, rest } = useMemo(() => {
    const held = (c: TradeCoin) => (account?.qty[c] ?? 0) > 0;
    // The same colours as Home's holdings: by value, then held coins with no price yet.
    const tints = coinTints([
      ...(account ? holdingsOf(account.cash, account.qty, priceMap).map((h) => h.coin) : []),
      ...TRADE_COINS.filter((c) => held(c) && priceMap[c] === undefined),
    ]);
    const items: CoinItem[] = TRADE_COINS.map((coin) => {
      const qty = account?.qty[coin] ?? 0;
      const price = priceMap[coin];
      const priced = qty > 0 && price !== undefined;
      return {
        coin,
        quote: quotes[coin],
        heldQty: qty,
        heldUsd: priced ? qty * price : null,
        sinceBought: priced && account ? sinceBought(account.fills, coin, qty, price) : null,
        tint: tints[coin],
      };
    });
    return {
      // Biggest first; a held coin without a price yet goes last.
      mine: items.filter((i) => i.heldQty > 0).sort((a, b) => (b.heldUsd ?? -1) - (a.heldUsd ?? -1)),
      rest: items.filter((i) => !(i.heldQty > 0)),
    };
  }, [account, priceMap, quotes]);

  const openCoin = (coin: TradeCoin) => {
    setOpen(coin);
    setShown(coin);
  };
  const close = () => setOpen(null);
  const seeActivity = () => {
    afterClose.current = () => navigate('activity');
    setOpen(null);
  };
  const onClosed = () => {
    const next = afterClose.current;
    afterClose.current = null;
    next?.();
  };

  if (mode === 'live') {
    return (
      <ScreenFrame name="Trade" mode={mode} onModeChange={onModeChange}>
        <Section n="01" title="Trade" flush={!phone} meta={<Meta>Live</Meta>}>
          <Card padded style={styles.prose}>
            <Text style={text.heading}>Live trades come later</Text>
            <Text style={[text.body, styles.gap8]}>They will use test money on Base Sepolia. Until then, practise with pretend money in Demo.</Text>
            <Button label="Switch to Demo" variant="secondary" fit haptic="select" onPress={() => onModeChange('demo')} style={styles.gap24} />
          </Card>
        </Section>
      </ScreenFrame>
    );
  }

  // Tablet: 2 across. Desktop: 3, or 4 once the content reaches 1200.
  const cols = layout.kind === 'tablet' ? 2 : layout.contentWidth >= 1200 ? 4 : 3;
  const group = (items: CoinItem[], fold: boolean) =>
    phone ? (
      <CoinRows
        items={items}
        loading={loading}
        onOpen={openCoin}
        limit={fold && items.length > FOLD + 1 ? FOLD : undefined}
        expanded={expanded}
        onToggle={() => setExpanded((e) => !e)}
      />
    ) : (
      <CoinTiles items={items} loading={loading} cols={cols} width={layout.contentWidth} gap={layout.cardGap} selected={open} onOpen={openCoin} />
    );

  // Above the first list: why trading can't happen right now, then the market in one line.
  const pulse = offline ? null : pulseText(marketPulse(quotes));
  const lead: ReactNode = (
    <>
      {offline ? (
        <Notice
          tone="error"
          body="Prices are offline. Trades need live prices."
          action={{ label: 'Try again', onPress: prices.retry, loading: prices.fetching }}
          style={styles.notice}
        />
      ) : null}
      {pulse ? (
        <Text style={[text.readout, styles.pulse]} numberOfLines={1}>
          {pulse}
        </Text>
      ) : loading ? (
        <Skeleton width={160} height={12} style={styles.pulseSkeleton} />
      ) : null}
    </>
  );

  return (
    <ScreenFrame name="Trade" mode={mode} onModeChange={onModeChange}>
      {/* Wide screens: the fixed header already gives the page its top space. */}
      <Section n="01" title="Pretend money" flush={!phone} meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
        <MoneyCard cash={account?.cash ?? null} total={total} since={since} wide={!phone} helperBeside={layout.contentWidth >= HELPER_BESIDE} />
      </Section>

      {mine.length > 0 ? (
        <Section n="02" title="Your coins" meta={<PriceStatus />}>
          {lead}
          {group(mine, false)}
        </Section>
      ) : null}

      <Section
        n={mine.length > 0 ? '03' : '02'}
        title="All coins"
        meta={mine.length > 0 ? <Meta>{`${rest.length} coins`}</Meta> : <PriceStatus />}
      >
        {mine.length > 0 ? null : lead}
        {group(rest, true)}
      </Section>

      <OrderSheet coin={shown} visible={open !== null} onClose={close} onClosed={onClosed} onSeeActivity={seeActivity} />
    </ScreenFrame>
  );
}

/**
 * Where the prices stand: loading, offline, or when they last came in ("Updated 12s
 * ago", every 5 seconds). The light is lit only while prices are fresh, and glows once
 * each time new ones arrive.
 */
function PriceStatus() {
  const { loading, offline, browserOffline, updatedAt } = usePrices();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  if (loading || updatedAt === null) return <Meta led={<Led on={false} />}>{offline || browserOffline ? 'Prices offline' : 'Loading prices'}</Meta>;
  if (offline || browserOffline) return <Meta led={<Led on={false} />}>Prices offline</Meta>;
  const fresh = now - updatedAt <= STALE_MS;
  return <Meta led={<Led on={fresh} pulseKey={updatedAt} />}>{`Updated ${formatAgo(updatedAt, now)}`}</Meta>;
}

/** Cash to spend (big), the account's total beside it, and how it has done since the start. */
function MoneyCard({
  cash,
  total,
  since,
  wide,
  helperBeside,
}: {
  cash: number | null;
  total: number | null;
  since: Change | null;
  /** Tablet and desktop: the figures in fixed columns, left to right. */
  wide: boolean;
  helperBeside: boolean;
}) {
  const down = since !== null && since.changeUsd <= -0.005;
  const sinceLine =
    since !== null ? (
      <Text style={[text.readout, styles.gap4, down && styles.loss, !wide && styles.right]} numberOfLines={1}>
        {`${formatSignedUsd(since.changeUsd)} · ${formatSignedPct(since.changePct, 2)} since start`}
      </Text>
    ) : null;
  const helper = (
    <Text style={[text.fine, helperBeside ? styles.helperBeside : styles.gap16]} numberOfLines={2}>
      Real prices from Coinbase. Each trade pays a {FEE_PCT} fee, like a real swap.
    </Text>
  );
  // Labels on one line, numbers on the next (on their baselines), so the two figures line up.
  const row = wide ? styles.rowWide : styles.rowPhone;
  const grid = (
    <View>
      <View style={row}>
        <Text style={[text.label, wide && styles.colWide]}>Cash to spend</Text>
        <Text style={[text.label, wide && styles.colWide]}>Total</Text>
      </View>
      <View style={[row, styles.baseline, styles.gap4]}>
        <View style={wide ? styles.colWide : null}>
          <MoneyText value={cash} format={(n) => formatUsd(n)} style={text.cash} skeleton={{ width: 140, height: 32 }} />
        </View>
        <View style={wide ? styles.colWide : null}>
          <MoneyText value={total} format={(n) => formatUsd(n)} style={text.number} skeleton={{ width: 88, height: 16 }} />
        </View>
      </View>
      <View style={wide ? styles.sinceWide : styles.sincePhone}>{sinceLine}</View>
    </View>
  );
  return (
    <Card padded>
      {helperBeside ? (
        <View style={styles.beside}>
          {grid}
          {helper}
        </View>
      ) : (
        <>
          {grid}
          {helper}
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
  loss: { color: color.loss },
  right: { textAlign: 'right' },
  prose: { maxWidth: size.prose },
  notice: { marginBottom: 12 },
  pulse: { marginBottom: 8 },
  pulseSkeleton: { marginTop: 2, marginBottom: 10 },
  rowPhone: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  rowWide: { flexDirection: 'row' },
  baseline: { alignItems: 'baseline' },
  colWide: { width: 240 },
  sincePhone: { alignItems: 'flex-end' },
  sinceWide: { marginLeft: 240 },
  beside: { flexDirection: 'row', alignItems: 'flex-end', gap: 32 },
  helperBeside: { flex: 1, maxWidth: 360, marginLeft: 'auto' },
});
