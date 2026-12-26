import { Text } from 'react-native';

import { useAccount, useCryptoAt, useStockAccount } from '../../api/hooks';
import { AddPaperCash } from '../../components/AddPaperCash';
import { Hint } from '../../components/Hint';
import { AmountField, Card, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { MONEY } from './logic';
import { shared } from './parts';
import { freeCashText, MIN_MIX_USD } from './stockMixes';
import { SettingSheet } from './tiles';

type Props = { n: string; value: string; onChange: (text: string) => void };

/** The least a crypto strategy starts with (the API's MIN_ALLOCATION_CENTS). */
export const MIN_STRATEGY_USD = 10;

/** The money for a new crypto strategy: the first thing under "What it does", wherever you open or set one up. */
export function CryptoMoney({ n, value, onChange }: Props) {
  const { paper } = useSession();
  const at = useCryptoAt();
  const free = useAccount().data?.free.cash;
  const least = `At least ${formatUsd(MIN_STRATEGY_USD, 0)}.`;
  const field = (
    <AmountField
      label="Put in"
      value={value}
      min={MIN_STRATEGY_USD}
      max={free}
      onChange={onChange}
      hint={free !== undefined ? `Free cash: ${formatUsd(free)}. ${least}` : least}
    />
  );
  return (
    <Section n={n} title="How much" hint={<Hint id="howMuch" />}>
      <Card padded>
        {field}
        <AddPaperCash style={shared.gap8} />
        <Text style={[text.fine, shared.gap8]}>{`The most this strategy can use.${paper ? '' : ` ${at.strategyMoney}`}`}</Text>
      </Card>
      <SettingSheet id={MONEY} title="How much">
        {field}
      </SettingSheet>
    </Section>
  );
}

/** The money for a new stock mix or stock rule, from your free stock cash. */
export function StockMoney({ n, value, onChange, note }: Props & { note?: string | null }) {
  const account = useStockAccount();
  return (
    <Section n={n} title="How much" hint={<Hint id="stockHowMuch" />}>
      <Card padded>
        <AmountField
          label="Put in"
          value={value}
          min={MIN_MIX_USD}
          max={account.data ? Math.max(0, account.data.freeCash) : undefined}
          onChange={onChange}
          hint={`At least ${formatUsd(MIN_MIX_USD, 0)}.`}
        />
        <Text style={[text.fine, shared.gap8]}>
          {[account.data ? freeCashText(account.data) : account.error ? `Can't check your stock cash: ${account.error.message}` : 'Checking your stock cash…', note].filter(Boolean).join(' ')}
        </Text>
      </Card>
    </Section>
  );
}
