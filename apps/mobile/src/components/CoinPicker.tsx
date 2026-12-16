import type { TradeCoin } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { PICKER_COINS, pickerCoins } from '../screens/trade/coinList';
import { SearchField } from './Field';
import { Choice, Choices } from './ui';

// A form's coin picker. Demo trades hundreds of coins, so with more than a few it adds a search: the chips are the
// coins picked, then the search's first matches (the featured coins when nothing is typed).

function Search({ coins, query, onChange }: { coins: readonly TradeCoin[]; query: string; onChange: (q: string) => void }) {
  const id = useId();
  if (coins.length <= PICKER_COINS) return null;
  return <SearchField label="Find a coin" nativeID={`coinpick${id}`} value={query} onChangeText={onChange} placeholder="Name or symbol, like BTC" style={styles.search} />;
}

/** Pick one coin. */
export function CoinChoice({ label, coins, value, onChange }: { label: string; coins: readonly TradeCoin[]; value: TradeCoin | undefined; onChange: (c: TradeCoin) => void }) {
  const [query, setQuery] = useState('');
  return (
    <View>
      <Search coins={coins} query={query} onChange={setQuery} />
      <Choice<TradeCoin> label={label} options={pickerCoins(coins, value ? [value] : [], query)} value={value} onChange={onChange} />
    </View>
  );
}

/** Pick one or more coins. */
export function CoinChoices({ label, coins, values, onChange }: { label: string; coins: readonly TradeCoin[]; values: readonly TradeCoin[]; onChange: (c: TradeCoin[]) => void }) {
  const [query, setQuery] = useState('');
  return (
    <View>
      <Search coins={coins} query={query} onChange={setQuery} />
      <Choices<TradeCoin> label={label} options={pickerCoins(coins, values, query)} values={values} onChange={onChange} />
    </View>
  );
}

const styles = StyleSheet.create({ search: { marginBottom: 12 } });
