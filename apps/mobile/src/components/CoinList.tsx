import { COIN_NAMES, type TradeCoin } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { NATIVE_DRIVER, useReducedMotion, useTickFlash } from '../hooks/motion';
import { change24hPct, type Quote } from '../lib/coinbase';
import { formatPrice, formatQty, formatSignedPct, formatSignedUsd, formatUsd } from '../lib/format';
import type { Change } from '../lib/insights';
import { card, color, duration, ease, radius, text } from '../theme';
import { Icon } from './Icon';
import { Appear, Card, CoinMark, Skeleton, Tap, webOnly } from './ui';

// The coins on the Trade screen: rows in one card on phones, a grid of tiles from
// tablet width up. Prices flash the way they moved on each refresh, so the list
// never looks frozen. Entrances run once, on mount; refreshes never replay them.
// A coin you hold gets an ink ring (orange stays for things you can act on).
// An empty list draws nothing, not an empty card.

export type CoinItem = {
  coin: TradeCoin;
  quote: Quote | undefined;
  /** Coins held; 0 when none. */
  heldQty: number;
  /** What they are worth now; null when none are held or there's no price yet. */
  heldUsd: number | null;
  /** How the held coins have moved since they were bought. */
  sinceBought: Change | null;
};

const DIALOG = webOnly({ 'aria-haspopup': 'dialog' });

const isDown = (pct: number, decimals: number) => Number(pct.toFixed(decimals)) < 0;

/** A signed percentage, in the loss colour when it is down. */
export function ChangeText({ pct, suffix = '', style }: { pct: number; suffix?: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={[text.readout, style, isDown(pct, 2) && styles.loss]} numberOfLines={1}>
      {formatSignedPct(pct, 2)}
      {suffix}
    </Text>
  );
}

/** A small filled triangle: the way the price last moved. */
function TickGlyph({ dir }: { dir: 'up' | 'down' }) {
  return (
    <Svg width={8} height={6} viewBox="0 0 8 6">
      <Path d={dir === 'up' ? 'M0 6L4 0L8 6Z' : 'M0 0L8 0L4 6Z'} fill={dir === 'up' ? color.ink : color.loss} />
    </Svg>
  );
}

/**
 * A live price. Each new price washes its background (ink up, loss down) with a small
 * ▲ or ▼, fading over about 700 ms. With reduced motion there's no wash, and the ▲ or ▼
 * simply stays for the last move. While it loads, a skeleton; with none, a dim dash.
 * Size the skeleton to the text's line height, less 4: it sits centred in a box as
 * tall as the line, so the layout doesn't move when the price arrives.
 */
export function PriceTag({
  price,
  loading,
  style,
  skeleton = { width: 72, height: 16 },
  glyphSide = 'left',
}: {
  price: number | undefined;
  loading: boolean;
  style: StyleProp<TextStyle>;
  skeleton?: { width: number; height: number };
  /** Where the ▲ or ▼ shows: left of a right-aligned price, right of a left-aligned one. */
  glyphSide?: 'left' | 'right';
}) {
  const reduced = useReducedMotion();
  const { dir, opacity } = useTickFlash(price);
  if (price === undefined) {
    if (loading) {
      return (
        <View style={[styles.skeletonLine, { height: skeleton.height + 4 }]}>
          <Skeleton width={skeleton.width} height={skeleton.height} />
        </View>
      );
    }
    return <Text style={[style, styles.dim]}>—</Text>;
  }
  const down = dir === 'down';
  return (
    <View style={styles.tag}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.wash,
          glyphSide === 'left' ? styles.washLeft : styles.washRight,
          { backgroundColor: down ? color.lossWash : color.inkWash, opacity },
        ]}
      />
      {dir ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.glyph, glyphSide === 'left' ? styles.glyphLeft : styles.glyphRight, { opacity: reduced ? 1 : opacity }]}
        >
          <TickGlyph dir={dir} />
        </Animated.View>
      ) : null}
      <Text style={style} numberOfLines={1}>
        {formatPrice(price)}
      </Text>
    </View>
  );
}

/** What a held coin is worth, or how much of it, when there's no price yet. */
const holdText = (item: CoinItem) =>
  `You hold ${item.heldUsd !== null ? formatUsd(item.heldUsd) : `${formatQty(item.heldQty)} ${item.coin}`}`;

const isLoss = (change: Change | null) => change !== null && change.changeUsd <= -0.005;

/** "−$0.30 since bought", with a word joiner after the sign so a line never breaks between "−" and "$". */
function sinceText(change: Change | null) {
  return change ? `${formatSignedUsd(change.changeUsd).replace(/^([+\u2212-])/, '$1\u2060')} since bought` : null;
}

function rowLabel(item: CoinItem) {
  const change = item.quote ? change24hPct(item.quote) : null;
  const parts = [COIN_NAMES[item.coin]];
  if (item.quote) parts.push(formatPrice(item.quote.price));
  if (change !== null) parts.push(`${formatSignedPct(change, 2)} today`);
  if (item.heldQty > 0) parts.push(holdText(item));
  const since = sinceText(item.sinceBought);
  if (since) parts.push(since);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Phones: rows in one card.

/** The card's inner corners, so a row's highlight and focus ring follow the card's curve. */
const INNER = radius.card - 1;

function CoinRow({
  item,
  loading,
  first,
  last,
  index,
  onPress,
}: {
  item: CoinItem;
  loading: boolean;
  first: boolean;
  last: boolean;
  index: number;
  onPress: () => void;
}) {
  const { coin, quote } = item;
  const held = item.heldQty > 0;
  const change = quote ? change24hPct(quote) : null;
  const since = held ? item.sinceBought : null;
  return (
    <Appear index={index} style={!first && styles.rule}>
      <Tap
        feedback="highlight"
        insetRing
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={rowLabel(item)}
        accessibilityHint="Opens buy and sell"
        {...DIALOG}
        style={[styles.row, first && styles.firstRow, last && styles.lastRow]}
      >
        <CoinMark coin={coin} size={32} ring={held ? color.ink : undefined} />
        <View style={styles.rowName}>
          <Text style={text.name} numberOfLines={1}>
            {COIN_NAMES[coin]}
          </Text>
          {/* Held: what you hold, on its own line (the mark already names the coin), wrapping rather than cut. */}
          {held ? (
            <Text style={[text.readout, styles.ink, styles.gap4]} numberOfLines={2}>
              {holdText(item)}
            </Text>
          ) : (
            <Text style={[text.small, styles.gap4]} numberOfLines={1}>
              {coin}
            </Text>
          )}
          {since ? (
            <Text style={[text.readout, styles.gap4, isLoss(since) && styles.loss]} numberOfLines={2}>
              {sinceText(since)}
            </Text>
          ) : null}
        </View>
        <View style={styles.end}>
          <PriceTag price={quote?.price} loading={loading} style={text.number} />
          {change !== null ? (
            <ChangeText pct={change} style={styles.gap4} />
          ) : loading ? (
            <Skeleton width={48} height={12} style={styles.changeSkeleton} />
          ) : null}
        </View>
      </Tap>
    </Appear>
  );
}

/** "Show 7 more": a full-width row whose chevron turns over (150 ms, overshooting a little) once the rest are showing. */
function MoreRow({ expanded, hidden, onPress }: { expanded: boolean; hidden: number; onPress: () => void }) {
  const reduced = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(expanded ? 1 : 0));
  useEffect(() => {
    if (reduced) {
      turn.setValue(expanded ? 1 : 0);
      return;
    }
    // A toggle: it turns with a little overshoot, like the Buy/Sell switch.
    const a = Animated.timing(turn, { toValue: expanded ? 1 : 0, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [expanded, reduced, turn]);
  const label = expanded ? 'Show fewer' : `Show ${hidden} more`;
  return (
    <View style={styles.rule}>
      <Tap
        feedback="highlight"
        insetRing
        onPress={onPress}
        haptic="select"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
        style={[styles.more, styles.lastRow]}
      >
        <Text style={text.action}>{label}</Text>
        <Animated.View style={{ transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) }] }}>
          <Icon name="chevron" color={color.ink} size={16} />
        </Animated.View>
      </Tap>
    </View>
  );
}

/**
 * Coins as rows in one card. With `limit`, only that many show until "Show N more"
 * (`expanded` and `onToggle` belong to the screen, so the choice survives a refresh).
 */
export function CoinRows({
  items,
  loading,
  onOpen,
  limit,
  expanded = false,
  onToggle,
  style,
}: {
  items: readonly CoinItem[];
  loading: boolean;
  onOpen: (coin: TradeCoin) => void;
  limit?: number;
  expanded?: boolean;
  onToggle?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const folds = limit !== undefined && items.length > limit && !!onToggle;
  if (items.length === 0) return null;
  const shown = folds && !expanded ? items.slice(0, limit) : items;
  return (
    <Card style={[styles.clip, style]}>
      {shown.map((item, i) => (
        <CoinRow
          key={item.coin}
          item={item}
          loading={loading}
          first={i === 0}
          last={i === shown.length - 1 && !folds}
          // Rows shown by "Show more" stagger in from the first of them.
          index={folds && limit !== undefined && i >= limit ? i - limit : i}
          onPress={() => onOpen(item.coin)}
        />
      ))}
      {folds && onToggle ? <MoreRow expanded={expanded} hidden={items.length - (limit ?? 0)} onPress={onToggle} /> : null}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Tablet and desktop: a grid of tiles.

function CoinTile({
  item,
  loading,
  width,
  index,
  selected,
  onPress,
}: {
  item: CoinItem;
  loading: boolean;
  width: number;
  index: number;
  selected: boolean;
  onPress: () => void;
}) {
  const { coin, quote } = item;
  const held = item.heldQty > 0;
  const change = quote ? change24hPct(quote) : null;
  const since = held ? item.sinceBought : null;
  return (
    <Appear index={index} style={{ width }}>
      <Tap
        onPress={onPress}
        lift
        hoverOverlay={color.inkWash}
        accessibilityRole="button"
        accessibilityLabel={rowLabel(item)}
        accessibilityHint="Opens buy and sell"
        {...DIALOG}
        style={[card.base, styles.tile, selected && styles.tileSelected]}
      >
        <View style={styles.tileHead}>
          <CoinMark coin={coin} size={40} ring={held ? color.ink : undefined} />
          <View style={styles.rowName}>
            <Text style={text.name} numberOfLines={1}>
              {COIN_NAMES[coin]}
            </Text>
            <Text style={[text.small, styles.gap4]} numberOfLines={1}>
              {coin}
            </Text>
          </View>
        </View>
        <View style={styles.tilePrice}>
          <PriceTag price={quote?.price} loading={loading} style={text.cash} skeleton={{ width: 128, height: 36 }} glyphSide="right" />
        </View>
        {/* A tile keeps to four facts. Held: the coin, its price, what you hold and how it has
            done since you bought (today's move is in the order drawer). Not held: today's move. */}
        {held ? (
          <View style={styles.tileHeld}>
            <Text style={[text.readout, styles.ink]} numberOfLines={2}>
              {holdText(item)}
            </Text>
            {since ? (
              <Text style={[text.readout, styles.gap4, isLoss(since) && styles.loss]} numberOfLines={2}>
                {sinceText(since)}
              </Text>
            ) : null}
          </View>
        ) : change !== null ? (
          <ChangeText pct={change} suffix=" today" style={styles.gap4} />
        ) : loading ? (
          <Skeleton width={88} height={12} style={styles.changeSkeleton} />
        ) : (
          <Text style={[text.readout, styles.gap4]}> </Text>
        )}
      </Tap>
    </Appear>
  );
}

/**
 * Coins as tiles, `cols` across, all as tall as the tallest in their row. `width` is a
 * first guess; the grid then measures itself, since a scrollbar can take some of it.
 */
export function CoinTiles({
  items,
  loading,
  cols,
  width,
  gap,
  selected,
  onOpen,
}: {
  items: readonly CoinItem[];
  loading: boolean;
  cols: number;
  width: number;
  gap: number;
  selected: TradeCoin | null;
  onOpen: (coin: TradeCoin) => void;
}) {
  const [measured, setMeasured] = useState<number | null>(null);
  // Floored to a pixel, so rounding never pushes the last tile onto a new row.
  const tileWidth = Math.floor(((measured ?? width) - gap * (cols - 1)) / cols);
  if (items.length === 0) return null;
  return (
    <View style={[styles.grid, { gap }]} onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}>
      {items.map((item, i) => (
        <CoinTile
          key={item.coin}
          item={item}
          loading={loading}
          width={tileWidth}
          index={i}
          selected={selected === item.coin}
          onPress={() => onOpen(item.coin)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  loss: { color: color.loss },
  dim: { color: color.ink2 },
  ink: { color: color.ink },
  gap4: { marginTop: 4 },
  end: { alignItems: 'flex-end' },
  clip: { overflow: 'hidden' },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  firstRow: { borderTopLeftRadius: INNER, borderTopRightRadius: INNER },
  lastRow: { borderBottomLeftRadius: INNER, borderBottomRightRadius: INNER },
  rowName: { flex: 1, minWidth: 0 },
  skeletonLine: { justifyContent: 'center' },
  changeSkeleton: { marginTop: 8 },
  tag: { justifyContent: 'center' },
  wash: { position: 'absolute', top: -2, bottom: -2, borderRadius: 4 },
  washLeft: { left: -18, right: -4 },
  washRight: { left: -4, right: -18 },
  glyph: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  glyphLeft: { left: -13 },
  glyphRight: { right: -13 },
  more: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { flex: 1, padding: 24, overflow: 'hidden' },
  // 0.5 thicker, so 0.5 less padding: the content never shifts.
  tileSelected: { borderWidth: 1.5, borderColor: color.ink, padding: 23.5 },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tilePrice: { marginTop: 16, alignSelf: 'flex-start' },
  tileHeld: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
});
