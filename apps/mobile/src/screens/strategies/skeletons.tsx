import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card, Skeleton } from '../../components/ui';
import { radius } from '../../theme';

// The Strategies tab's loading shapes, each drawn like what it stands for, so nothing jumps when the real thing arrives.

/** Read out once as "loading"; the shapes inside stay silent. */
function Busy({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} aria-busy>
      {children}
    </View>
  );
}

/** Your level: the name and Change, the ruler, who it's for. */
export function LevelSkeleton() {
  return (
    <Busy label="Loading your level">
      <Card padded>
        <View style={styles.between}>
          <Skeleton width={120} height={28} />
          <Skeleton width={96} height={48} radius={radius.sm} />
        </View>
        <Skeleton width="100%" height={40} style={styles.gap16} />
        <Skeleton width="100%" height={14} style={styles.gap16} />
        <Skeleton width="70%" height={14} style={styles.gap8} />
      </Card>
    </Busy>
  );
}

/** A strategy card: its tags, name, two lines of summary, the record strip and its main risk. */
function StrategyCardShape() {
  return (
    <Card padded>
      <View style={styles.row}>
        <Skeleton width={88} height={24} radius={radius.sm} />
        <Skeleton width={112} height={24} radius={radius.sm} />
      </View>
      <Skeleton width="55%" height={24} style={styles.gap12} />
      <Skeleton width="100%" height={14} style={styles.gap8} />
      <Skeleton width="75%" height={14} style={styles.gap8} />
      <Skeleton width="100%" height={60} radius={radius.sm} style={styles.gap16} />
      <Skeleton width={96} height={11} style={styles.gap16} />
      <Skeleton width="90%" height={14} style={styles.gap8} />
    </Card>
  );
}

export function StrategyCardsSkeleton() {
  return (
    <Busy label="Loading strategies">
      <View style={styles.stack}>
        <StrategyCardShape />
        <StrategyCardShape />
      </View>
    </Busy>
  );
}

/** One strategy's page: its head card, then how it works. */
export function StrategySkeleton() {
  return (
    <Busy label="Loading the strategy">
      <View style={styles.sectionGap}>
        <Skeleton width={140} height={11} />
        <Card padded style={styles.gap8}>
          <Skeleton width={88} height={24} radius={radius.sm} />
          <Skeleton width="60%" height={32} style={styles.gap12} />
          <Skeleton width="100%" height={16} style={styles.gap8} />
          <Skeleton width="70%" height={16} style={styles.gap8} />
        </Card>
      </View>
      <View style={styles.sectionGap}>
        <Skeleton width={140} height={11} />
        <Card padded style={styles.gap8}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.row, i > 0 && styles.gap12]}>
              <Skeleton width={20} height={14} />
              <View style={styles.grow}>
                <Skeleton width="100%" height={16} />
                <Skeleton width="60%" height={16} style={styles.gap8} />
              </View>
            </View>
          ))}
        </Card>
      </View>
    </Busy>
  );
}

/** A form's sections: a label, then a card of choices on a sunk track and a line of help. */
export function FormSkeleton({ label, sections = 3 }: { label: string; sections?: number }) {
  return (
    <Busy label={label}>
      {Array.from({ length: sections }, (_, i) => (
        <View key={i} style={styles.sectionGap}>
          <Skeleton width={120} height={11} />
          <Card padded style={styles.gap8}>
            <Skeleton width={110} height={11} />
            <Skeleton width="85%" height={48} radius={24} style={styles.gap8} />
            <Skeleton width="65%" height={13} style={styles.gap8} />
          </Card>
        </View>
      ))}
    </Busy>
  );
}

/** A subscription's value: status and mode, the big number, the change. */
export function ValueSkeleton() {
  return (
    <Busy label="Loading your subscription">
      <View style={styles.sectionGap}>
        <Skeleton width={100} height={11} />
        <Card padded style={styles.gap8}>
          <View style={styles.between}>
            <Skeleton width={96} height={12} />
            <Skeleton width={112} height={24} radius={radius.sm} />
          </View>
          <Skeleton width="50%" height={36} style={styles.gap12} />
          <Skeleton width="80%" height={14} style={styles.gap8} />
          <Skeleton width="60%" height={13} style={styles.gap12} />
        </Card>
      </View>
    </Busy>
  );
}

/** Rule cards: the status line, name, summary, the lots line, then Pause and Delete. */
export function RuleCardsSkeleton({ cards = 1 }: { cards?: number }) {
  return (
    <Busy label="Loading your rules">
      <View style={styles.stack}>
        {Array.from({ length: cards }, (_, i) => (
          <Card key={i} padded>
            <View style={styles.row}>
              <Skeleton width={8} height={8} radius={4} />
              <Skeleton width={48} height={12} />
              <Skeleton width={112} height={24} radius={radius.sm} />
            </View>
            <Skeleton width="50%" height={24} style={styles.gap12} />
            <Skeleton width="100%" height={16} style={styles.gap8} />
            <Skeleton width="60%" height={13} style={styles.gap12} />
            <View style={[styles.row, styles.gap16]}>
              <Skeleton width="auto" height={48} radius={radius.sm} style={styles.grow} />
              <Skeleton width="auto" height={48} radius={radius.sm} style={styles.grow} />
            </View>
          </Card>
        ))}
      </View>
    </Busy>
  );
}

/** The rule kinds: a name, a summary, the note and Build. */
export function TemplatesSkeleton() {
  return (
    <Busy label="Loading the rule types">
      <View style={styles.stack}>
        {[0, 1].map((i) => (
          <Card key={i} padded>
            <Skeleton width="45%" height={24} />
            <Skeleton width="100%" height={16} style={styles.gap8} />
            <Skeleton width="70%" height={13} style={styles.gap12} />
            <Skeleton width="100%" height={48} radius={radius.sm} style={styles.gap16} />
          </Card>
        ))}
      </View>
    </Busy>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  grow: { flex: 1 },
  stack: { gap: 16 },
  sectionGap: { marginTop: 32 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  gap16: { marginTop: 16 },
});
