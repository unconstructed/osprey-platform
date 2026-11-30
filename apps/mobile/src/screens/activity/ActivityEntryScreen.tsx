import { COIN_NAMES, type ActivityEntry, type Fill } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Empty, Led, Loaded, Meta, PRETEND_TRADE, Row, Section } from '../../components/ui';
import { formatPrice, formatUsd, formatWhen, zoneName } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, font, text } from '../../theme';
import { amountText, exactQty, poolLabel, rememberedEntry, rememberEntries, sourceLabel } from './entries';

// One ledger entry: what happened and why, and for a trade the fill (coin, side, quantity, price, fee, pool,
// source). There is no GET /activity/{id}: the entry comes from the Activity list, or is looked up page by page.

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
        <Empty title="We couldn't find that entry" body="It may be too far back to look up here." action={{ label: 'Back', onPress: back }} />
      </Section>
    );

  return (
    <ScreenFrame title="Details">
      {known ? (
        body(known)
      ) : (
        <Loaded q={q} label="Loading">
          {(found) => body(found)}
        </Loaded>
      )}
    </ScreenFrame>
  );
}

function EntryDetails({ entry }: { entry: ActivityEntry }) {
  const amount = amountText(entry);
  const refused = entry.kind === 'blocked' || entry.kind === 'dropped';
  return (
    <>
      <Section n="01" title="What happened" meta={<Meta>{formatWhen(entry.at, undefined, true)}</Meta>}>
        <Card padded>
          <Text style={text.heading}>{entry.title}</Text>
          {entry.detail ? <Text style={[text.body, styles.gap8]}>{entry.detail}</Text> : null}
          {amount ? <Text style={[text.title, styles.gap16, refused && styles.muted]}>{amount}</Text> : null}
          {refused ? <Text style={[text.fine, styles.gap8]}>Nothing was traded.</Text> : null}
          {entry.why ? (
            <View style={styles.why}>
              <Text style={styles.whyKey}>Why</Text>
              <Text style={[text.body, styles.grow, styles.whyText]}>{entry.why}</Text>
            </View>
          ) : null}
        </Card>
      </Section>
      {entry.fill ? <FillDetails fill={entry.fill} /> : null}
    </>
  );
}

function FillDetails({ fill }: { fill: Fill }) {
  const inSleeve = !!fill.subscriptionId;
  const subs = useApi(inSleeve ? 'subscriptions' : null, api.getSubscriptions);
  const strategies = useApi(inSleeve ? 'strategies' : null, api.getStrategies);
  const buy = fill.side === 'buy';
  return (
    <Section n="02" title="Fill" meta={<Meta led={<Led on={false} />}>Pretend</Meta>}>
      <Card>
        <Row first label="Coin" value={`${COIN_NAMES[fill.coin]} (${fill.coin})`} />
        <Row label="Side" value={buy ? 'Bought' : 'Sold'} />
        <Row label="Quantity" value={`${exactQty(fill.qty)} ${fill.coin}`} />
        <Row label="Price" value={formatPrice(fill.price)} />
        <Row label={buy ? 'Spent' : 'Sold for'} value={formatUsd(fill.usd)} detail={buy ? 'Fee included' : 'Before the fee'} />
        <Row label="Fee" value={formatUsd(fill.fee)} detail="0.3%, a placeholder for swap costs" />
        {buy ? null : <Row label="Cash received" value={formatUsd(fill.usd - fill.fee)} />}
        <Row label="Pool" value={poolLabel(fill, subs.data, strategies.data)} />
        <Row label="Source" value={sourceLabel(fill.source)} />
        <Row label="Time" value={`${formatWhen(fill.at, undefined, true)} ${zoneName()}`} />
        <View style={styles.note}>
          <Text style={text.fine}>{`${PRETEND_TRADE}. Pretend money at the live Coinbase price.`}</Text>
        </View>
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  muted: { color: color.ink2 },
  why: { flexDirection: 'row', gap: 8, marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  whyKey: { width: 32, fontFamily: font.monoMedium, fontSize: 10, lineHeight: 24, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { color: color.ink },
  note: { padding: 16, borderTopWidth: 1, borderTopColor: color.line },
});
