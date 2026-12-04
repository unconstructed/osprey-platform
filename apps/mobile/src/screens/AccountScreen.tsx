import type { AccountMode } from '@osprey/shared';
import { Children, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Linking, Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon } from '../components/Icon';
import { Columns, ScreenFrame } from '../components/ScreenFrame';
import { SetupCard } from '../components/SetupCard';
import { EmptyState, Notice } from '../components/StateView';
import { useToast } from '../components/Toast';
import { Button, Card, Led, Meta, MoneyText, Section, Skeleton, Tap, TextButton } from '../components/ui';
import { useLogin, WalletPrompt } from '../components/WalletPrompt';
import { BASE_SEPOLIA } from '../config';
import { useLayout } from '../hooks/layout';
import { useWalletBalances } from '../hooks/useWalletBalances';
import {
  accountColumns,
  BALANCES_NOTICE,
  balancedWidth,
  balancesView,
  demoSince,
  sectionNumbers,
  walletMeta,
  type AccountSection,
  type BalancesView,
} from '../lib/account';
import { announce } from '../lib/announce';
import { formatAgo, formatQty, formatUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import { accountValue } from '../lib/paper';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { useSession } from '../state/session';
import { color, font, size, text } from '../theme';
import type { Wallet } from '../wallet/types';
import { useWallet } from '../wallet/WalletProvider';

// Getting started, the login, the user's own test wallet on Base Sepolia and its test
// money, and a line on the Demo account, so the screen is never empty. The same in Live
// and Demo. Phones: one column, with Log in pinned above the tab bar. Wider: the screen's
// action top right, and the sections in two columns of about the same height.

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

/** Content this wide puts the sections in two columns. */
const TWO_COLUMNS = 600;
/** Only a backstop, for a logout that never lands: it normally takes a moment. */
const LOGOUT_MS = 8000;
const WEB = Platform.OS === 'web';

type Read = ReturnType<typeof useWalletBalances>;
type Style = StyleProp<ViewStyle>;

export function AccountScreen({ mode, onModeChange }: Props) {
  const layout = useLayout();
  const phone = layout.kind === 'phone';
  const wallet = useWallet();
  const { setup } = useSession();
  const { login, opening } = useLogin(wallet);
  const read = useWalletBalances(wallet.status === 'in' ? wallet.address : null);
  const { browserOffline: offline } = usePrices();
  const loggedIn = wallet.status === 'in';
  const view = balancesView({ balances: read.balances, failed: read.failed, loading: read.loading, offline });
  const wide = layout.contentWidth >= TWO_COLUMNS;
  const columns = accountColumns({ setup: !setup.dismissed, money: loggedIn }, wide);
  const n = sectionNumbers(columns);
  const meta = walletMeta(wallet.status);
  useReadWhenBackOnline(offline, loggedIn, read.refresh);

  // The one primary: pinned above the tab bar on phones, top right wider up.
  const loginButton = wallet.status === 'out' ? <Button label="Log in" variant="primary" onPress={login} loading={opening} /> : null;
  // While a notice shows, its own Try again is the one way to read again (and offline, none is offered).
  const refreshButton =
    loggedIn && !view.notice ? <Button label="Refresh balances" variant="ghost" onPress={read.refresh} loading={read.refreshing} /> : null;

  // Wide screens: the fixed header already gives each column's first section its top
  // space. One column: a readable width, so a label row ends where its card does.
  const section = (key: AccountSection, first: boolean) => {
    const flush = first && !phone;
    const style = wide ? undefined : styles.single;
    switch (key) {
      case 'setup':
        return (
          <Section key={key} n={n.setup ?? ''} title="Getting started" flush={flush} style={style}>
            {/* The pinned (or header) Log in is the screen's own, so the checklist doesn't offer a second. */}
            <SetupCard variant="full" offerLogin={false} />
          </Section>
        );
      case 'wallet':
        return (
          <Section key={key} n={n.wallet ?? ''} title="Wallet" flush={flush} style={style} meta={<Meta led={<Led on={meta.lit} />}>{meta.label}</Meta>}>
            {/* Always mounted, so a login that finishes here gets its "Wallet ready" (then it folds away). */}
            <WalletPrompt
              wallet={wallet}
              onUseDemo={() => onModeChange('demo')}
              showAction={false}
              style={loggedIn ? { marginBottom: layout.cardGap } : undefined}
            />
            {wallet.status === 'in' ? <WalletCard wallet={wallet} /> : null}
          </Section>
        );
      case 'money':
        return (
          <Section key={key} n={n.money ?? ''} title="Test money" flush={flush} style={style} meta={<Meta>Base Sepolia</Meta>}>
            <TestMoney read={read} view={view} refreshInCard={phone} />
          </Section>
        );
      case 'demo':
        return (
          <Section key={key} n={n.demo ?? ''} title="Demo account" flush={flush} style={style} meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
            <DemoRow mode={mode} onModeChange={onModeChange} />
          </Section>
        );
    }
  };

  return (
    <ScreenFrame name="Account" mode={mode} onModeChange={onModeChange} pinned={loginButton} action={loginButton ?? refreshButton}>
      {/* Keyed sections, so the login that brings in the test money doesn't remount the
          wallet and lose its "Wallet ready" moment. */}
      {wide ? (
        <Columns minWidth={TWO_COLUMNS}>
          {columns.map((keys, i) => (
            <View key={i}>{keys.map((key, j) => section(key, j === 0))}</View>
          ))}
        </Columns>
      ) : (
        columns[0].map((key, j) => section(key, j === 0))
      )}
    </ScreenFrame>
  );
}

/** Back online: read the balances at once, as the offline notice promised, not at the next 30-second read. */
function useReadWhenBackOnline(offline: boolean, loggedIn: boolean, refresh: () => void) {
  const was = useRef(offline);
  useEffect(() => {
    if (was.current && !offline && loggedIn) refresh();
    was.current = offline;
  }, [offline, loggedIn, refresh]);
}

/** Opens a page in the browser, and says so if it can't. */
function useOpenUrl(): (url: string) => void {
  const toast = useToast();
  return (url) => {
    Linking.openURL(url).catch(() => toast.show({ text: "That page didn't open. Try again.", tone: 'error' }));
  };
}

/** The logged-in wallet: who, the address (to copy or look up), and a way out. */
function WalletCard({ wallet }: { wallet: Extract<Wallet, { status: 'in' }> }) {
  const toast = useToast();
  // Busy from the press until the logout lands, which takes this card away.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => setLeaving(false), LOGOUT_MS);
    return () => clearTimeout(id);
  }, [leaving]);

  const copy = () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    const missed = () => toast.show({ text: "Copy didn't work here. Select the address instead.", tone: 'error' });
    if (!clipboard) return missed();
    clipboard.writeText(wallet.address).then(() => {
      haptics.success();
      toast.show({ text: 'Address copied', tone: 'success' });
    }, missed);
  };

  return (
    <Card padded>
      {/* As typed, never upper-cased: it's how people check which account this is. */}
      {wallet.email ? (
        <Text style={text.fine} numberOfLines={1} ellipsizeMode="middle">
          {wallet.email}
        </Text>
      ) : null}
      <Text style={[text.name, wallet.email ? styles.gap8 : null]}>Your wallet address</Text>
      <Address value={wallet.address} style={styles.gap4} />
      {/* Phones have no clipboard here; the address stays selectable. */}
      {WEB ? <Button label="Copy address" icon="copy" variant="ghost" fit onPress={copy} style={styles.gap16} /> : null}
      <LinkList style={styles.gap16}>
        <LinkRow label="View on BaseScan" provider="Base Sepolia" url={`${BASE_SEPOLIA.explorer}/address/${wallet.address}`} />
      </LinkList>
      <Text style={[text.fine, styles.gap16]}>Privy keeps the keys safe for you. Osprey never sees them.</Text>
      <Button
        label="Log out"
        variant="ghost"
        fit
        loading={leaving}
        onPress={() => {
          setLeaving(true);
          wallet.logout();
        }}
        style={styles.gap24}
      />
    </Card>
  );
}

/**
 * The wallet's test ETH and USDC: skeletons while they load, a plain notice (with Try
 * again) when Base Sepolia doesn't answer, or a calmer one offline, and a way to get
 * some when both are zero.
 */
function TestMoney({ read, view, refreshInCard }: { read: Read; view: BalancesView; refreshInCard: boolean }) {
  const open = useOpenUrl();
  const now = useNow(read.updatedAt !== null);
  useSayWhenRefreshed(read.refreshing, read.failed);
  const loading = view.body === 'loading';
  const offline = view.notice === 'offline';

  return (
    <Card padded>
      {view.notice ? (
        <Notice
          tone={offline ? 'info' : 'error'}
          body={BALANCES_NOTICE[view.notice]}
          // Offline, a retry can't work: the balances are read again once the connection is back.
          action={offline ? undefined : { label: 'Try again', onPress: read.refresh, loading: read.refreshing }}
          style={view.body === 'none' ? null : styles.noticeGap}
        />
      ) : null}
      {view.body === 'empty' ? (
        <EmptyState
          icon="account"
          title="Your test wallet is empty"
          body="Get free test USDC and ETH to try Live."
          action={{ label: 'Get test USDC', onPress: () => open(BASE_SEPOLIA.usdcFaucet) }}
          secondary={{ label: 'Get test ETH', onPress: () => open(BASE_SEPOLIA.ethFaucet) }}
          style={styles.empty}
        />
      ) : (
        <>
          {view.body === 'none' ? null : (
            <View
              accessible={loading}
              accessibilityRole={loading ? 'progressbar' : undefined}
              accessibilityLabel={loading ? 'Loading balances' : undefined}
              aria-busy={loading || undefined}
            >
              <BalanceRow label="Test ETH" value={read.balances?.eth ?? null} format={formatQty} loading={loading} />
              <BalanceRow label="Test USDC" value={read.balances?.usdc ?? null} format={formatDollars} loading={loading} />
              {/* When they were read. The line keeps its place through a refresh (it only
                  fades), so the buttons below never move under a second tap. */}
              <View style={styles.stamp}>
                {loading ? (
                  <Skeleton width={120} height={12} />
                ) : read.updatedAt !== null ? (
                  <Text style={[text.fine, read.refreshing && styles.faded]} numberOfLines={1}>
                    Updated {formatAgo(read.updatedAt, now)}
                  </Text>
                ) : null}
              </View>
            </View>
          )}
          <Text style={[text.fine, styles.gap8]}>Test coins have no value.</Text>
          <LinkList style={styles.gap8}>
            <LinkRow label="Get test USDC" provider="Circle faucet" url={BASE_SEPOLIA.usdcFaucet} />
            <LinkRow label="Get test ETH" provider="Coinbase faucet" url={BASE_SEPOLIA.ethFaucet} />
          </LinkList>
        </>
      )}
      {/* The notice's Try again does the same, so it's one or the other. */}
      {refreshInCard && !view.notice ? (
        <Button label="Refresh balances" variant="ghost" onPress={read.refresh} loading={read.refreshing} style={styles.gap16} />
      ) : null}
    </Card>
  );
}

/**
 * Tells a screen reader when a refresh comes back with balances. The "Updated" line
 * isn't a live region: it ages every 10 seconds, and each change would be read out.
 * A refresh that fails shows its notice, which speaks for itself.
 */
function useSayWhenRefreshed(refreshing: boolean, failed: boolean) {
  const was = useRef(refreshing);
  useEffect(() => {
    if (was.current && !refreshing && !failed) announce('Balances updated');
    was.current = refreshing;
  }, [refreshing, failed]);
}

/** The time now, every 10 seconds while `on`, so "Updated just now" ages honestly. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** USDC is a dollar: two decimals, "1,204.50". */
const formatDollars = (n: number) => formatUsd(n).replace('$', '');

function BalanceRow({ label, value, format, loading }: { label: string; value: number | null; format: (n: number) => string; loading: boolean }) {
  return (
    <View style={styles.balance}>
      <Text style={text.name}>{label}</Text>
      {loading ? <Skeleton width={64} height={16} /> : <MoneyText value={value} format={format} style={text.number} />}
    </View>
  );
}

/** DM Mono is 0.6 em a character. */
const ADDRESS_CHAR = 13 * 0.6;

/**
 * The address in full, selectable. When it can't fit on one line it wraps into even
 * lines, never leaving one character alone (a soft wrap, so a copy stays one string).
 */
function Address({ value, style }: { value: string; style?: Style }) {
  const [room, setRoom] = useState(0);
  const maxWidth = balancedWidth(value.length, room, ADDRESS_CHAR);
  return (
    <View style={style} onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      <Text selectable style={[styles.address, maxWidth ? { maxWidth } : null]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * Rows with a hairline above each and below the last, edge to edge across the card, and
 * 4 of air on each side of every hairline, so no two rows' targets touch.
 */
function LinkList({ children, style }: { children: ReactNode; style?: Style }) {
  const { cardPad } = useLayout();
  return (
    <View style={[styles.links, { marginHorizontal: -cardPad }, style]}>
      {Children.map(children, (child) => (
        <View style={styles.rule}>{child}</View>
      ))}
    </View>
  );
}

/** A 48-tall row that opens a page in the browser: what it does, whose page, and the outward arrow. */
function LinkRow({ label, provider, url }: { label: string; provider: string; url: string }) {
  const { cardPad } = useLayout();
  const open = useOpenUrl();
  return (
    <Tap
      feedback="highlight"
      insetRing
      onPress={() => open(url)}
      accessibilityRole="link"
      accessibilityLabel={`${label}, ${provider}`}
      accessibilityHint="Opens in your browser"
      style={[styles.linkRow, { paddingHorizontal: cardPad }]}
    >
      {/* Two lines at most on the narrowest columns, rather than cut short. */}
      <Text style={[text.action, styles.linkLabel]} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[text.label, styles.provider]} numberOfLines={1}>
        {provider}
      </Text>
      <Icon name="external" size={16} color={color.ink2} />
    </Tap>
  );
}

/**
 * The Demo account in a line: what it's worth now, how that compares with the start, and
 * its trades. From Live, the way to its trades switches to Demo first, and says so.
 */
function DemoRow({ mode, onModeChange }: Props) {
  const { account, loadFailed } = useDemo();
  const { quotes, loading: pricesLoading } = usePrices();
  const { navigate } = useSession();
  const priceMap = useMemo(() => pricesOf(quotes), [quotes]);
  // The saved account couldn't be read and nothing was traded since: the blank one in
  // memory says nothing about it, so no figures.
  const unread = loadFailed && (account?.fills.length ?? 0) === 0;
  const total = account && !unread ? accountValue(account.cash, account.qty, priceMap) : null;
  const since = account && total !== null ? demoSince(total, account.startUsd) : null;
  // Waiting on the account, or on the first prices for coins it holds: a skeleton, not a dash.
  const loading = !account || (!unread && total === null && pricesLoading);

  return (
    <Card padded>
      <View style={styles.demo}>
        <View style={styles.demoText}>
          <Text style={text.label}>Worth now</Text>
          {/* As tall as the figure's line, so nothing moves when it arrives. */}
          <View style={styles.demoValue}>
            <MoneyText
              value={total}
              format={formatUsd}
              style={styles.demoNumber}
              numberOfLines={1}
              skeleton={loading ? { width: 120, height: 24 } : undefined}
            />
          </View>
          {since ? (
            <Text style={[text.readout, since.down && styles.loss]}>{since.text}</Text>
          ) : loading ? (
            <Skeleton width={160} height={12} style={styles.lineSkeleton} />
          ) : (
            <Text style={text.readout}>{unread ? "Your Demo account didn't open." : 'Since start: waiting for prices'}</Text>
          )}
        </View>
        <TextButton
          label={mode === 'live' ? 'See Demo Activity' : 'See Activity'}
          onPress={() => {
            if (mode === 'live') onModeChange('demo');
            navigate('activity');
          }}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  single: { maxWidth: size.prose },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
  address: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.ink },
  noticeGap: { marginBottom: 16 },
  empty: { paddingVertical: 8, paddingHorizontal: 0 },
  stamp: { height: 20, justifyContent: 'center' },
  faded: { opacity: 0 },
  balance: { height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  links: { borderBottomWidth: 1, borderBottomColor: color.line },
  rule: { borderTopWidth: 1, borderTopColor: color.line, paddingVertical: 4 },
  linkRow: { minHeight: 48, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  linkLabel: { flex: 1 },
  provider: { flexShrink: 0 },
  demo: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 16, rowGap: 8 },
  demoText: { flexGrow: 1, flexShrink: 1, minWidth: 200, gap: 4 },
  demoValue: { height: 28, justifyContent: 'center' },
  demoNumber: { fontFamily: font.medium, fontSize: 20, lineHeight: 28, letterSpacing: -0.2, color: color.ink },
  loss: { color: color.loss },
  lineSkeleton: { marginVertical: 2 },
});
