import { type PricePoint, type PriceRange, type TradeCoin } from '@osprey/shared';
import { useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';

import { coinName } from '../../state/coins';
import * as api from '../../api/client';
import { useApi, type CacheKey } from '../../api/hooks';
import { ChartZoom, useTap, useZoomHeight, ZoomButton } from '../../components/ChartZoom';
import { ChartChange, DotChart } from '../../components/DotChart';
import { RangeKeys } from '../../components/RangeKeys';
import { ErrorBox, Skeleton } from '../../components/ui';
import { formatPrice, formatSignedPct, formatUsd } from '../../lib/format';
import { color, font, radius, shadow, text } from '../../theme';
import { chartStats, COIN_RANGES, formatSignedPrice, pointWhen, priceDecimals, RANGE_PARAM, RANGE_WHEN, type CoinRange } from './coinChart';

const CHART_HEIGHT = 120;
/** chartPaths' right margin: the last point sits this far in from the edge. */
const RIGHT = 14;
/** A flat line while the history loads. */
const FLAT = [1, 1];
/** The day's line is fetched again every minute (the server keeps it that long); the live price moves its end. */
const DAY_POLL_MS = 60_000;
/** What sits around the enlarged chart's line: the header, the price, the range keys and the line under them. */
const ZOOM_AROUND = 320;

/**
 * A coin's price over a day, week, month or year on the dark display: the price, its change over the range, and the
 * line. Touch and drag along the line to read the price at any point; let go and it shows the live price again. Tap
 * it to open it full screen.
 */
export function CoinChart({ coin, live }: { coin: TradeCoin; live: number | undefined }) {
  return <PriceChart name={coinName(coin)} cacheKey={`priceHistory:${coin}`} load={(r) => api.getPriceHistory(coin, r)} live={live} />;
}

type PriceChartProps = {
  name: string;
  /** The history's cache key without the range, e.g. 'stockHistory:AAPL'. */
  cacheKey: CacheKey;
  load: (range: PriceRange) => Promise<{ points: PricePoint[] }>;
  live: number | undefined;
};

/** The same chart for anything with a price history: a coin, or a stock (whose day is its latest trading day). */
export function PriceChart(props: PriceChartProps) {
  // One range for both sizes: a range picked in the big chart is still picked when it closes.
  const [range, setRange] = useState<CoinRange>('1D');
  const [zoom, setZoom] = useState(false);
  const big = useZoomHeight(ZOOM_AROUND);
  return (
    <>
      <ChartBody {...props} range={range} setRange={setRange} height={CHART_HEIGHT} onExpand={() => setZoom(true)} />
      <ChartZoom visible={zoom} title={props.name} onClose={() => setZoom(false)}>
        {zoom ? <ChartBody {...props} range={range} setRange={setRange} height={big} /> : null}
      </ChartZoom>
    </>
  );
}

function ChartBody({
  name,
  cacheKey,
  load,
  live,
  range,
  setRange,
  height,
  onExpand,
}: PriceChartProps & { range: CoinRange; setRange: (r: CoinRange) => void; height: number; onExpand?: () => void }) {
  const q = useApi(`${cacheKey}:${range}` as CacheKey, () => load(RANGE_PARAM[range]), {
    pollMs: range === '1D' ? DAY_POLL_MS : undefined,
  });
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  const area = useRef<ComponentRef<typeof View>>(null);
  const box = useRef({ x: 0, width: 1 });

  const points = q.data?.points ?? [];
  const values = points.map((p) => p.price);
  // The live price (every 15 seconds) moves the end of the line between fetches.
  if (live !== undefined && values.length > 0) values[values.length - 1] = live;
  const ready = values.length >= 2;
  const marker = ready && at !== null ? Math.min(at, values.length - 1) : null;
  const stats = ready ? chartStats(values, marker) : null;
  const price = stats?.price ?? live;

  // Where along the line a finger is, from its page position (the measured line, less the right margin).
  const pickAt = (pageX: number) => {
    if (!ready) return;
    const share = (pageX - box.current.x) / Math.max(1, box.current.width - RIGHT);
    setAt(Math.max(0, Math.min(values.length - 1, Math.round(share * (values.length - 1)))));
  };
  const tap = useTap(onExpand);
  const touch = {
    onStartShouldSetResponder: () => ready,
    onMoveShouldSetResponder: () => ready,
    onResponderGrant: (e: GestureResponderEvent) => {
      tap.grant(e);
      const pageX = e.nativeEvent.pageX;
      area.current?.measure((_x, _y, w, _h, left) => {
        box.current = { x: left, width: w };
        pickAt(pageX);
      });
    },
    onResponderMove: (e: GestureResponderEvent) => {
      tap.move(e);
      pickAt(e.nativeEvent.pageX);
    },
    onResponderRelease: () => {
      setAt(null);
      tap.release();
    },
    onResponderTerminate: () => {
      setAt(null);
      tap.cancel();
    },
    // Scrolling the page wins over a drag that is mostly up or down.
    onResponderTerminationRequest: () => true,
  };

  const when = marker !== null ? pointWhen(points[marker].t, range) : RANGE_WHEN[range];
  const summary =
    stats && price !== undefined
      ? `${name} price ${formatPrice(price)}. ${RANGE_WHEN[range]}: ${formatSignedPct(stats.changePct, 2)}, high ${formatPrice(stats.high)}, low ${formatPrice(stats.low)}.`
      : `${name} price ${price !== undefined ? formatPrice(price) : 'loading'}.`;

  return (
    <View>
      <View style={styles.display} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessible accessibilityLabel={summary}>
        <View style={styles.top}>
          <View style={styles.price}>
            <PriceFigure price={price} />
          </View>
          <View style={styles.delta}>
            {stats ? (
              <ChartChange
                sign={Math.sign(Number(stats.changePct.toFixed(2)))}
                figures={[formatSignedPrice(stats.changeUsd, stats.price), formatSignedPct(stats.changePct, 2)]}
                when={when}
              />
            ) : q.error ? (
              <Text style={styles.status}>Chart not loaded</Text>
            ) : (
              <Skeleton width={140} height={12} dark />
            )}
          </View>
        </View>
        <View ref={area} style={[styles.chart, { height }]} {...touch}>
          {width > 0 ? <DotChart values={ready ? values : FLAT} width={width} height={height} still={!ready} marker={marker} /> : null}
        </View>
      </View>
      {onExpand ? (
        <View style={styles.zoomAt}>
          <ZoomButton dark onPress={onExpand} />
        </View>
      ) : null}
      <RangeKeys
        options={COIN_RANGES}
        value={range}
        onChange={(r) => {
          setAt(null);
          setRange(r);
        }}
      />
      {q.error && !q.data ? (
        <View style={styles.gap8}>
          <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
        </View>
      ) : stats ? (
        <Text style={[text.fine, styles.gap8]}>
          {`${RANGE_WHEN[range]}: high ${formatPrice(stats.high)}, low ${formatPrice(stats.low)}. ${onExpand ? 'Tap the chart to enlarge it, or drag along it' : 'Drag along the chart'} to read a price.`}
        </Text>
      ) : null}
    </View>
  );
}

/** The big price: tabular digits, the cents (or four places under $1) smaller. */
function PriceFigure({ price }: { price: number | undefined }) {
  if (price === undefined) {
    return (
      <>
        <Text style={styles.currency}>$</Text>
        <Text style={[text.hero, styles.dim]}>—</Text>
      </>
    );
  }
  const [whole, part] = formatUsd(price, priceDecimals(price)).slice(1).split('.');
  return (
    <>
      <Text style={styles.currency}>$</Text>
      <Text style={text.hero}>
        {whole}
        <Text style={styles.cents}>{`.${part}`}</Text>
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  display: { borderRadius: radius.card, backgroundColor: color.display, overflow: 'hidden', boxShadow: shadow.displayEdge },
  top: { paddingHorizontal: 16, paddingTop: 16 },
  price: { height: 56, flexDirection: 'row', alignItems: 'baseline' },
  currency: { alignSelf: 'flex-start', marginTop: 8, marginRight: 4, fontFamily: font.light, fontSize: 25, lineHeight: 28, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  dim: { color: color.onDisplay2 },
  cents: { fontFamily: font.light, fontSize: 25, letterSpacing: -0.75, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  delta: { height: 16, marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  status: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.onDisplay2 },
  chart: { marginTop: 12 },
  zoomAt: { position: 'absolute', top: 8, right: 8 },
  gap8: { marginTop: 8 },
});
