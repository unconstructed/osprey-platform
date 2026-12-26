import type { Me, Permission } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useCryptoAt, useRealCrypto, useRun, type ApiKey, type ApiQuery } from '../../api/hooks';
import { SidePicker } from '../../components/AppBar';
import { Hint } from '../../components/Hint';
import { MoneyBadge } from '../../components/Money';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Loaded, Meta, OptionalAmountField, Row, Section } from '../../components/ui';
import { confirmWithBiometrics } from '../../lib/biometric';
import { formatUsd } from '../../lib/format';
import { useRealTradeCoins } from '../../state/coins';
import { COINBASE_PERMISSION_WARNING, REAL_PERMISSION_WARNING, realPermissionCaps, type RealCrypto } from '../../lib/realMoney';
import { useSession } from '../../state/session';
import { FormSkeleton } from '../strategies/skeletons';
import { TradeTerms } from '../trade/RealSwaps';
import { color, text } from '../../theme';
import {
  capsText,
  formatCap,
  formatDay,
  formatLimit,
  LIMIT_MAX_USD,
  LIMIT_MIN_USD,
  listCoins,
  optionalAmount,
  permissionCapsProblem,
  permissionStatus,
  reminderText,
  smallerCap,
} from './logic';
import { SavedBar, useSavedFlash } from '../../components/SavedBar';

// The auto-trading permission (simulated for the alpha): what Auto-trade may do without asking each time.

// A grant also lets strategies it had stopped catch up at once: their trades, approvals and money change too.
const CHANGES: ApiKey[] = ['permission', 'activity', 'inbox', 'subscriptions', 'account', 'approvals'];
const BOUNDS = { min: LIMIT_MIN_USD, max: LIMIT_MAX_USD };
const PAPER_PERMISSION = 'Trades run while you are away. Each one goes to Activity and your inbox.';
const STOCKS_PERMISSION =
  'Covers your stock mixes, rules and recurring buys. Orders only: Osprey never moves money out of your stock account.';

const TITLE = 'Auto-trading permission';

export function PermissionScreen() {
  const { side } = useSession();
  const q = useApi('permission', api.getPermission);
  // Lives here, not in the form: a grant brings a new answer, which starts the form again.
  const [granted, flash] = useSavedFlash();
  const p = q.data;
  if (!p) {
    return (
      <ScreenFrame title={TITLE}>
        <SidePicker />
        <Loaded q={q} label="Loading the permission" skeleton={<FormSkeleton label="Loading the permission" sections={2} />}>
          {() => null}
        </Loaded>
      </ScreenFrame>
    );
  }
  // A new answer (granted, revoked, new caps, the other side's) starts the form again from it.
  return <PermissionBody key={`${side}:${p.status}:${p.grantedAt}:${p.maxPerTradeUsd}:${p.maxPerDayUsd}`} q={q} p={p} granted={granted} onGranted={flash} />;
}

function PermissionBody({ q, p, granted, onGranted }: { q: ApiQuery<Permission>; p: Permission; granted: boolean; onGranted: () => void }) {
  const { me, side, paper } = useSession();
  // Crypto: Osprey's key on your wallet, within its caps. Stocks: orders in your Alpaca account. The paper
  // account has one permission for both its sides.
  if (paper) return <Body q={q} p={p} granted={granted} onGranted={onGranted} me={me} paper />;
  return side === 'crypto' ? <CryptoPermissionBody q={q} p={p} granted={granted} onGranted={onGranted} /> : <Body q={q} p={p} granted={granted} onGranted={onGranted} me={me} />;
}

function CryptoPermissionBody(props: { q: ApiQuery<Permission>; p: Permission; granted: boolean; onGranted: () => void }) {
  const { me } = useSession();
  const crypto = useRealCrypto().data?.crypto ?? null;
  return <Body {...props} me={me} onCrypto crypto={crypto} />;
}

function Body({
  q,
  p,
  granted,
  onGranted,
  me,
  onCrypto = false,
  crypto = null,
  paper = false,
}: {
  q: ApiQuery<Permission>;
  p: Permission;
  granted: boolean;
  onGranted: () => void;
  me: Me;
  onCrypto?: boolean;
  crypto?: RealCrypto | null;
  paper?: boolean;
}) {
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'grant' | 'revoke' | null>(null);
  const at = useCryptoAt();
  const warning = at.coinbase ? COINBASE_PERMISSION_WARNING : REAL_PERMISSION_WARNING;
  const coins = useRealTradeCoins(onCrypto);
  const status = permissionStatus(p);
  const reminder = reminderText(p);
  const active = p.status === 'active';

  // The current caps when it is on; when none is on, no caps (your own limits, if any, apply to every trade anyway).
  // A cap starts at most at your limit. null is no cap.
  const { maxPerTradeUsd: tradeLimit, maxPerDayUsd: dayLimit } = me.limits;
  const startTrade = p.maxPerTradeUsd === null ? null : smallerCap(p.maxPerTradeUsd, tradeLimit);
  const startDay = p.maxPerDayUsd === null ? null : smallerCap(p.maxPerDayUsd, dayLimit);
  const [tradeOn, setTradeOn] = useState(startTrade !== null);
  const [dayOn, setDayOn] = useState(startDay !== null);
  const [perTrade, setPerTrade] = useState(startTrade === null ? '' : String(startTrade));
  const [perDay, setPerDay] = useState(startDay === null ? '' : String(startDay));
  const trade = optionalAmount(tradeOn, perTrade);
  const day = optionalAmount(dayOn, perDay);
  const capsReason = permissionCapsProblem(trade, day, me.limits);

  async function grant() {
    if (trade === undefined || day === undefined) return;
    if (!(await confirmWithBiometrics('Allow Osprey to auto-trade'))) {
      setSheet(null);
      return;
    }
    const done = await run(() => api.grantPermission({ maxPerTradeUsd: trade, maxPerDayUsd: day }), {
      invalidates: CHANGES,
    });
    setSheet(null);
    if (done) onGranted();
  }
  async function revoke() {
    await run(api.revokePermission, { invalidates: CHANGES, success: 'Auto-trading permission is off.' });
    setSheet(null);
  }

  return (
    <ScreenFrame
      title={TITLE}
      pinned={
        granted ? (
          <SavedBar label="Permission on for 90 days" />
        ) : (
          <Button
            label={active ? 'Grant again for 90 days' : 'Grant permission'}
            variant="primary"
            onPress={() => setSheet('grant')}
            disabledReason={capsReason}
          />
        )
      }
    >
      <Loaded q={q}>{() => null}</Loaded>
      <SidePicker />
      <Section n="01" title="Permission" hint={<Hint id="permission" />} meta={<Meta led={<Led on={status.on} tint={color.ink} />}>{status.label}</Meta>}>
        <Card>
          <View style={styles.pad}>
            <View style={styles.head}>
              <Text style={[text.heading, styles.grow]}>
                {active ? 'Auto-trade can trade for you' : 'Auto-trade is waiting for your yes'}
              </Text>
              <MoneyBadge />
            </View>
            <Text style={[text.body, styles.gap8]}>
              {active
                ? `${status.detail}.`
                : p.status === 'expired'
                  ? `${status.detail}. Auto-trade strategies, rules and buys are blocked until you grant it again.`
                  : 'Without it, Auto-trade strategies, rules and buys are blocked. Approve-each-trade works without it.'}
            </Text>
            {reminder ? <Text style={[text.fine, styles.gap8]}>{reminder}</Text> : null}
          </View>
          {active ? (
            <>
              {onCrypto ? <Row label="Coins" detail={`Trades only, in ${listCoins(p.allowedCoins)}`} /> : null}
              <Row label="Most per trade" value={formatLimit(p.maxPerTradeUsd, 'No cap')} />
              <Row label="Most per day" value={formatLimit(p.maxPerDayUsd, 'No cap')} />
              <Row label="Used today" detail="Auto-trade fills today" value={formatUsd(p.usedTodayUsd)} />
              {p.grantedAt ? <Row label="Granted" value={formatDay(p.grantedAt)} /> : null}
              <View style={styles.pad}>
                <Button label="Revoke permission" variant="danger" onPress={() => setSheet('revoke')} />
              </View>
            </>
          ) : null}
        </Card>
      </Section>

      <Section n="02" title={active ? 'Grant again' : 'Grant it'}>
        <Card padded>
          <Text style={text.name}>What it allows</Text>
          {paper ? (
            <>
              <Bullet>Paper trades only, in crypto and stocks, for your strategies, rules and recurring buys.</Bullet>
              <Bullet>Any amount, unless you set caps below.</Bullet>
              <Bullet>It never covers real money: that has its own permission.</Bullet>
            </>
          ) : onCrypto ? (
            <>
              <Bullet>{`Trades only, in ${listCoins(coins)}. What it buys or sells ${at.coinbase ? 'stays in' : 'always comes back to'} ${at.from}.`}</Bullet>
              <Bullet>{crypto ? realPermissionCaps(crypto) : 'Within Osprey’s caps, or less if you set caps below.'}</Bullet>
            </>
          ) : (
            <>
              <Bullet>Stock and fund orders for your mixes, rules and recurring buys, in your own stock account.</Bullet>
              <Bullet>Within your real-money caps in Account, and any caps you set below.</Bullet>
              <Bullet>Orders only: Osprey never moves money out of your stock account.</Bullet>
            </>
          )}
          <Bullet>It ends after 90 days. Your inbox reminds you 7 days before.</Bullet>
          <Bullet>Revoke it any time here. Pause everything turns it off too.</Bullet>
          {onCrypto ? (
            <>
              <Text style={[text.body, styles.gap8]}>{warning}</Text>
              <TradeTerms style={styles.gap8} />
            </>
          ) : null}
          {onCrypto && active && coins.some((c) => !p.allowedCoins.includes(c)) ? (
            <Text style={[text.fine, styles.gap8]}>
              Granted before it covered every coin? Grant again to cover them all; trades it blocked are made then. Granting again starts a new 90
              days.
            </Text>
          ) : null}
          <View style={styles.gap16}>
            <OptionalAmountField
              label="Most per trade"
              on={tradeOn}
              onToggle={setTradeOn}
              value={perTrade}
              onChange={setPerTrade}
              offLabel="No cap"
              onLabel="Set a cap"
              {...BOUNDS}
              hint={tradeLimit !== null ? `Your own limit of ${formatCap(tradeLimit)} a trade still applies.` : undefined}
            />
          </View>
          <View style={styles.gap16}>
            <OptionalAmountField
              label="Most per day"
              on={dayOn}
              onToggle={setDayOn}
              value={perDay}
              onChange={setPerDay}
              offLabel="No cap"
              onLabel="Set a cap"
              {...BOUNDS}
              hint={dayLimit !== null ? `Your own limit of ${formatCap(dayLimit)} a day still applies.` : undefined}
            />
          </View>
          {me.pause.paused ? (
            <Text style={[text.fine, styles.gap8, { color: color.loss }]}>
              Trading is paused. The permission only works once you resume.
            </Text>
          ) : null}
          <Text style={[text.fine, styles.gap16]}>
            {onCrypto ? 'Trades run while you are away. Each one goes to Activity and your inbox, with its fees.' : paper ? PAPER_PERMISSION : STOCKS_PERMISSION}
          </Text>
        </Card>
      </Section>

      <ConfirmSheet
        visible={sheet === 'grant'}
        title={active ? 'Grant it again?' : 'Allow auto-trading?'}
        body={
          paper
            ? `Paper money: Osprey may trade for you in your paper account, ${capsText(smallerCap(trade ?? null, tradeLimit), smallerCap(day ?? null, dayLimit))}, for 90 days.`
            : onCrypto
            ? `Real money: Osprey may trade ${listCoins(coins)} for you from ${at.from}, ${capsText(smallerCap(trade ?? null, tradeLimit), smallerCap(day ?? null, dayLimit))} and within Osprey's caps, for 90 days. ${warning}`
            : `Real money: Osprey may send stock orders for you in your stock account, ${capsText(smallerCap(trade ?? null, tradeLimit), smallerCap(day ?? null, dayLimit))} and within your real-money caps, for 90 days. ${STOCKS_PERMISSION}`
        }
        confirmLabel={active ? 'Grant again' : 'Allow auto-trading'}
        cancelLabel="Not now"
        busy={busy}
        onConfirm={() => void grant()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'revoke'}
        title="Revoke the permission?"
        body="Auto-trade strategies, rules and buys stop trading until you grant it again. Approve-each-trade keeps working, and nothing is sold."
        confirmLabel="Revoke permission"
        cancelLabel="Keep it on"
        danger
        busy={busy}
        onConfirm={() => void revoke()}
        onCancel={() => setSheet(null)}
      />
    </ScreenFrame>
  );
}

function Bullet({ children }: { children: string }) {
  return (
    <View style={styles.bullet}>
      <Text style={text.body}>·</Text>
      <Text style={[text.body, styles.grow]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  grow: { flex: 1 },
  bullet: { flexDirection: 'row', gap: 8, marginTop: 8 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
