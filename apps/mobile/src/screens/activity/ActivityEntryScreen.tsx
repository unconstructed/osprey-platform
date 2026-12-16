import { type ActivityEntry, type Fill } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { coinName } from '../../state/coins';
import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Empty, Led, Loaded, Meta, PRETEND_TRADE, Section, Skeleton } from '../../components/ui';
import { formatPrice, formatUsd, formatWhen, zoneName } from '../../lib/format';
import { fillCash } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, font, text } from '../../theme';
import { Readout, type ReadoutLine } from '../trade/parts';
import { amountText, exactQty, kindTag, poolLabel, rememberedEntry, rememberEntries, sourceLabel } from './entries';
import { useSession } from '../../state/session';

// One ledger entry as a printed receipt: what happened and why, and for a trade the fill (coin, side, quantity,
// price, fee, pool, source). There is no GET /activity/{id}: the entry comes from the Activity list, or is looked
// up page by page.

const FIND_PAGE = 200;
const FIND_PAGES = 5;

async function findEntry(id: string): Promise<ActivityEntry | null> {
  let before: string | undefined;
  for (let i = 0; i < FIND_PAGES; i++) {
    const page = await api.getActivity({ limit: FIND_PAGE, before });
    rememberEntries(page);
    const hit = page.find((e) => e.id === id);
    if (hit) return hit;
    if (page.length < FIND_PAGE) return null;
    before = page[page.length - 1].id;
  }
  return null;
}

export function ActivityEntryScreen({ id }: { id: string }) {
  const known = rememberedEntry(id);
  const q = useApi(known ? null : `activity:find:${id}`, () => findEntry(id));
  const { back } = useNav();

  const body = (entry: ActivityEntry | null) =>
    entry ? (
      <EntryDetails entry={entry} />
    ) : (
      <Section n="01" title="Details">
        <Empty
          icon="search"
          title="We couldn't find that entry"
          body="It may be too far back to look up here. Activity still has it."
          action={{ label: 'Back to Activity', onPress: back }}
        />
      </Section>
    );

  return (
    <ScreenFrame title="Details">
      {known ? (
        body(known)
      ) : (
        <Loaded q={q} label="Looking up the entry" skeleton={<ReceiptSkeleton />}>
          {(found) => body(found)}
        </Loaded>
      )}
    </ScreenFrame>
  );
}

/** A dotted tear line across the receipt. */
function Perforation() {
  return (
    <View style={styles.perf}>
      <Svg width="100%" height={1}>
        <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color.ink2} strokeWidth={1} strokeDasharray="4 4" />
      </Svg>
    </View>
  );
}

function EntryDetails({ entry }: { entry: ActivityEntry }) {
  const amount = amountText(entry);
  const refused = entry.kind === 'blocked' || entry.kind === 'dropped';
  const when = `${formatWhen(entry.at, undefined, true)} ${zoneName()}`;
  return (
    <>
      <Section n="01" title="Receipt" meta={<Meta>{formatWhen(entry.at, undefined, true)}</Meta>}>
        <Card>
          <View style={styles.pad}>
            <Text style={[text.label, text.labelStrong, refused && styles.refused]}>{kindTag(entry)}</Text>
            <Text style={[text.heading, styles.gap8]} accessibilityRole="header">
              {entry.title}
            </Text>
            {entry.detail ? <Text style={[text.body, styles.gap8]}>{entry.detail}</Text> : null}
            {amount ? (
              <Text
                style={[styles.amount, refused && styles.struck]}
                accessibilityLabel={refused ? `${amount}, not traded` : amount}
              >
                {amount}
              </Text>
            ) : null}
            {refused ? <Text style={[text.fine, styles.gap4]}>Nothing was traded.</Text> : null}
          </View>
          {entry.why ? (
            <>
              <Perforation />
              <View style={[styles.pad, styles.why]}>
                <Text style={styles.whyKey}>Why</Text>
                <Text style={[text.body, styles.grow, styles.whyText]}>{entry.why}</Text>
              </View>
            </>
          ) : null}
          {entry.fill ? null : (
            <>
              <Perforation />
              <View style={styles.pad}>
                <Readout lines={[{ label: 'Time', value: when }, { label: 'Ref', value: ref(entry.id) }]} />
              </View>
            </>
          )}
        </Card>
      </Section>
      {entry.fill ? <FillDetails fill={entry.fill} entryId={entry.id} /> : null}
    </>
  );
}

/** The last characters of the entry's id, printed like a receipt number. */
const ref = (id: string) => id.replace(/[^0-9a-z]/gi, '').slice(-8).toUpperCase();

function FillDetails({ fill, entryId }: { fill: Fill; entryId: string }) {
  const inSleeve = !!fill.subscriptionId;
  const subs = useApi(inSleeve ? 'subscriptions' : null, api.getSubscriptions);
  const strategies = useApi(inSleeve ? 'strategies' : null, api.getStrategies);
  const buy = fill.side === 'buy';
  // REAL MONEY mode: a swap on Base, its fee the network fee it paid.
  const real = useSession().mode === 'real';
  const cash = fillCash(fill, real);
  const figures: ReadoutLine[] = [
    { label: 'Coin', value: `${coinName(fill.coin)} (${fill.coin})` },
    { label: 'Side', value: buy ? 'Bought' : 'Sold' },
    { label: 'Quantity', value: `${exactQty(fill.qty)} ${fill.coin}` },
    { label: 'Price', value: formatPrice(fill.price) },
    ...(buy || real ? [] : [{ label: 'Sold for', value: formatUsd(fill.usd) }]),
    { label: cash.feeLabel, value: formatUsd(fill.fee) },
    { label: cash.label, value: formatUsd(cash.usd), strong: true },
  ];
  const where: ReadoutLine[] = [
    { label: 'Pool', value: poolLabel(fill, subs.data, strategies.data) },
    { label: 'Source', value: sourceLabel(fill.source) },
    { label: 'Time', value: `${formatWhen(fill.at, undefined, true)} ${zoneName()}` },
    { label: 'Ref', value: ref(entryId) },
  ];
  return (
    <Section n="02" title="Fill" meta={<Meta led={<Led on={real} />}>{real ? 'On Base' : 'Pretend'}</Meta>}>
      <Card>
        <View style={styles.pad}>
          <Readout lines={figures} />
          <Text style={[text.fine, styles.gap12]}>{cash.note}</Text>
        </View>
        <Perforation />
        <View style={styles.pad}>
          <Readout lines={where} />
        </View>
        <Perforation />
        <View style={styles.pad}>
          <Text style={text.fine}>
            {real ? 'A swap on Base from your own wallet, at the price it got. Its BaseScan link is in the entry above.' : `${PRETEND_TRADE}. Pretend money at the live Coinbase price.`}
          </Text>
        </View>
      </Card>
    </Section>
  );
}

/** Shaped like the receipt: tag, title, detail, the amount, then printed lines. */
function ReceiptSkeleton() {
  return (
    <View style={styles.skeleton} accessibilityRole="progressbar" accessibilityLabel="Looking up the entry" aria-busy>
      <Skeleton width={120} height={11} />
      <Card style={styles.gap8}>
        <View style={styles.pad}>
          <Skeleton width={48} height={11} />
          <Skeleton width="70%" height={24} style={styles.gap8} />
          <Skeleton width="90%" height={16} style={styles.gap8} />
          <Skeleton width={140} height={32} style={styles.gap16} />
        </View>
        <Perforation />
        <View style={styles.pad}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} width="100%" height={13} style={i ? styles.gap8 : null} />
          ))}
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16 },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  skeleton: { marginTop: 32 },
  refused: { color: color.loss },
  amount: { ...StyleSheet.flatten(text.cash), marginTop: 16 },
  struck: { color: color.ink2, textDecorationLine: 'line-through' },
  perf: { height: 1, marginHorizontal: 16, opacity: 0.5 },
  why: { flexDirection: 'row', gap: 8 },
  whyKey: { width: 32, fontFamily: font.monoMedium, fontSize: 10, lineHeight: 24, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { color: color.ink },
});
