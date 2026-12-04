import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { formatSignedPct } from '../lib/format';
import type { Strategy } from '../mock';
import { color, radius, text } from '../theme';
import { Sheet } from './Sheet';
import { Led } from './ui';

// How one strategy works, in a few facts. A bottom sheet on phones, a right-hand
// drawer from tablet up. Reading only: nothing here starts or trades anything, and
// pausing stays in Guardrails, where it stops everything at once.

/** Running, Paused (everything is), or Paused by you. `short`: "Off" for the last, where room is tight. */
export function strategyStatus(s: Strategy, paused: boolean, short = false): string {
  if (!s.on) return short ? 'Off' : 'Paused by you';
  return paused ? 'Paused' : 'Running';
}

export function StrategySheet({
  strategy,
  visible,
  paused,
  onClose,
  onClosed,
}: {
  /** The strategy to show. Keep it set while the sheet slides away. */
  strategy: Strategy | null;
  visible: boolean;
  paused: boolean;
  onClose: () => void;
  onClosed?: () => void;
}) {
  if (!strategy) return null;
  const running = strategy.on && !paused;
  return (
    <Sheet visible={visible} onClose={onClose} onClosed={onClosed} kind="panel" title={`How ${strategy.name} works`}>
      <Text style={[text.body, styles.about]}>{strategy.about}</Text>
      <View style={styles.facts}>
        <Fact label="Status">
          <View style={styles.status}>
            <Led on={running} size={8} />
            <Text style={text.name}>{strategyStatus(strategy, paused)}</Text>
          </View>
        </Fact>
        <Fact label="Max drop" hint="The most it has fallen from a high">
          <Text style={text.number}>{formatSignedPct(strategy.maxDropPct)}</Text>
        </Fact>
        <Fact label="30-day return" last>
          <Text style={[text.number, strategy.return30dPct < 0 && styles.loss]}>{formatSignedPct(strategy.return30dPct)}</Text>
        </Fact>
      </View>
      <Text style={[text.fine, styles.fine]}>Sample numbers for now. To stop every strategy at once, use Pause in Guardrails.</Text>
    </Sheet>
  );
}

function Fact({ label, hint, last = false, children }: { label: string; hint?: string; last?: boolean; children: ReactNode }) {
  return (
    <View style={[styles.fact, !last && styles.divider]}>
      <View style={styles.factText}>
        <Text style={text.label}>{label}</Text>
        {hint ? <Text style={text.fine}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  about: { color: color.ink },
  facts: { marginTop: 16, borderRadius: radius.md, borderWidth: 1, borderColor: color.line, backgroundColor: color.paper, paddingHorizontal: 16 },
  fact: { minHeight: 56, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  divider: { borderBottomWidth: 1, borderBottomColor: color.line },
  factText: { flex: 1, gap: 2 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  loss: { color: color.loss },
  fine: { marginTop: 16 },
});
