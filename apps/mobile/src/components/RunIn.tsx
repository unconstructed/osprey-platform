import type { TradeCoin } from '@osprey/shared';
import { StyleSheet, View } from 'react-native';

import * as api from '../api/client';
import type { CryptoBook } from '../api/client';
import { useApi } from '../api/hooks';
import { lacking, PLACE_NAME, placeLine, placeProblem } from '../lib/places';
import { useNav } from '../nav/nav';
import { OptionRow } from '../screens/strategies/parts';
import { useBookCoins, useCryptoBooks, useSession } from '../state/session';
import { keepDraft } from '../state/draft';
import { useOpenOnSide } from './AppBar';
import { Card, Section } from './ui';

/** The account a new strategy, rule or recurring buy starts in: its name ("Coinbase"), and why these coins can't trade
 * there, if so. Null in the paper account, which is one account. */
export function useRunIn(): { name: string; problem: (coins: readonly TradeCoin[]) => string | null } | null {
  const { paper, cryptoBook } = useSession();
  const there = useBookCoins()[cryptoBook];
  const on = useApi(paper ? null : 'realCrypto', api.getRealCrypto).data?.crypto?.on;
  if (paper) return null;
  const name = PLACE_NAME[cryptoBook];
  return { name, problem: (coins) => placeProblem(name, { on, lacks: lacking(coins, there) }) };
}

/**
 * "Run it in", first on every form that starts something with crypto: your accounts that trade crypto, each with its
 * free cash. Picking one opens this same form there, with what you typed (`draft`, read back with useKeptDraft).
 * Nothing in the paper account.
 */
export function RunIn({ n, coins, draftKey, draft }: { n: string; coins: readonly TradeCoin[]; draftKey: string; draft: unknown }) {
  const { cryptoBook } = useSession();
  const books = useCryptoBooks();
  const openOnSide = useOpenOnSide();
  const { route } = useNav();
  if (!books.length) return null;
  const pick = (book: CryptoBook) => {
    if (book === cryptoBook) return;
    keepDraft(draftKey, draft);
    void openOnSide(route, 'crypto', book);
  };
  return (
    <Section n={n} title="Run it in">
      <Card style={styles.clip}>
        <View accessibilityRole="radiogroup" accessibilityLabel="Run it in">
          {books.map((b, i) => (
            <BookOption key={b} book={b} coins={coins} first={i === 0} checked={b === cryptoBook} onPick={() => pick(b)} />
          ))}
        </View>
      </Card>
    </Section>
  );
}

function BookOption({ book, coins, first, checked, onPick }: { book: CryptoBook; coins: readonly TradeCoin[]; first: boolean; checked: boolean; onPick: () => void }) {
  const account = useApi('account', api.getAccount, { book });
  const crypto = useApi('realCrypto', api.getRealCrypto, { book });
  const lacks = lacking(coins, useBookCoins()[book]);
  const line = placeLine({ free: account.data?.free.cash, on: crypto.data?.crypto?.on, lacks, failed: !!account.error });
  return <OptionRow first={first} label={PLACE_NAME[book]} detail={line} checked={checked} disabled={!checked && lacks.length > 0} onPress={onPick} />;
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden' } });
