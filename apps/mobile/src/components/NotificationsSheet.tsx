import { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { formatCountdown } from '../lib/format';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { useSession, useSignalCountdown } from '../state/session';
import { color, radius, text } from '../theme';
import { Sheet } from './Sheet';
import { EmptyState } from './StateView';
import { Button, Led } from './ui';

// What's waiting for the person: today, only the sample signal. A bottom sheet on
// phones, a right-hand drawer on tablet and desktop.

const ACTION = `${SIGNAL.direction === 'buy' ? 'Buy' : 'Sell'} $${SIGNAL_CARD.amountUsd} of ${SIGNAL.coin}`;

export function NotificationsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { signal, paused, navigate } = useSession();
  // Go to the signal once the sheet has gone, so it never vanishes mid-slide.
  const review = useRef(false);
  const waiting = signal.state === 'waiting';

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onClosed={() => {
        if (!review.current) return;
        review.current = false;
        navigate('home', 'signal');
      }}
      kind="panel"
      title="Notifications"
    >
      {waiting ? (
        <View>
          <SignalRow paused={paused} />
          <Button
            label="Review signal"
            variant="secondary"
            onPress={() => {
              review.current = true;
              onClose();
            }}
            style={styles.action}
          />
        </View>
      ) : (
        <EmptyState icon="bell" title="Nothing waiting" body="New signals show up here." />
      )}
    </Sheet>
  );
}

function SignalRow({ paused }: { paused: boolean }) {
  const seconds = useSignalCountdown();
  return (
    <View style={styles.row}>
      <View style={styles.led}>
        <Led on={!paused} blink />
      </View>
      <View style={styles.body}>
        <Text style={text.label}>{SIGNAL_CARD.strategyName}</Text>
        <Text style={[text.heading, styles.title]}>{ACTION}</Text>
        <Text style={text.readout}>{paused ? 'On hold while trading is paused' : `Expires ${formatCountdown(seconds)}`}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: 12,
    padding: 16,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.paper,
  },
  // As tall as the label line, so the light sits centred on it.
  led: { height: 16, justifyContent: 'center' },
  body: { flex: 1, gap: 4 },
  title: { marginTop: 4 },
  action: { marginTop: 16 },
});
