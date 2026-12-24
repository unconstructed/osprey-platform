import type { StyleProp, ViewStyle } from 'react-native';
import { Text } from 'react-native';

import { usePaper } from '../api/hooks';
import { text } from '../theme';
import { PlaceholderBadge, RealMoneyBadge, RealMoneyNote } from './ui';

// Which money a crypto screen moves. Stock screens go by the stock account's owner instead (lib/realMoney.ts isReal).

/** "REAL MONEY" in red, or a plain "Paper" tag in the paper account. */
export function MoneyBadge() {
  return usePaper() ? <PlaceholderBadge label="Paper" /> : <RealMoneyBadge />;
}

/** What a form spends: the red real-money note, or small print in the paper account. */
export function MoneyNote({ body, style }: { body: string; style?: StyleProp<ViewStyle> }) {
  return usePaper() ? <Text style={[text.fine, style]}>{body}</Text> : <RealMoneyNote body={body} style={style} />;
}
