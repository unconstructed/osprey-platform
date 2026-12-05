import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card, Skeleton } from '../../components/ui';
import { color, radius } from '../../theme';

// Home's loading shapes: each one drawn like what it stands for, so nothing jumps when the real thing arrives.

/** Read out once as "loading"; the shapes inside stay silent. */
function Busy({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} aria-busy>
      {children}
    </View>
  );
}

/** A suggested trade: source and timer, the big title, why, the fine print, then Skip and Approve. */
export function ApprovalSkeleton({ label = 'Loading approvals' }: { label?: string }) {
  return (
    <Busy label={label}>
      <Card padded>
        <View style={styles.between}>
          <Skeleton width="50%" height={12} />
          <Skeleton width={72} height={12} />
        </View>
        <Skeleton width="70%" height={28} style={styles.gap16} />
        <View style={[styles.row, styles.gap12]}>
          <Skeleton width={32} height={12} />
          <View style={styles.grow}>
            <Skeleton width="100%" height={14} />
            <Skeleton width="60%" height={14} style={styles.gap8} />
          </View>
        </View>
        <Skeleton width="85%" height={12} style={styles.gap12} />
        <View style={[styles.row, styles.gap16]}>
          <Skeleton width="auto" height={48} radius={radius.sm} style={styles.skip} />
          <Skeleton width="auto" height={48} radius={radius.sm} style={styles.approve} />
        </View>
      </Card>
    </Busy>
  );
}

/** A list card: `rows` lines of a name and a detail, with a value or badge on the right. */
export function RowsSkeleton({ label, rows = 2, rowHeight = 56 }: { label: string; rows?: number; rowHeight?: number }) {
  return (
    <Busy label={label}>
      <Card style={styles.clip}>
        {Array.from({ length: rows }, (_, i) => (
          <View key={i} style={[styles.listRow, { minHeight: rowHeight }, i > 0 && styles.rule]}>
            <View style={styles.grow}>
              <Skeleton width="45%" height={16} />
              <Skeleton width="65%" height={12} style={styles.gap8} />
            </View>
            <Skeleton width={64} height={16} />
          </View>
        ))}
      </Card>
    </Busy>
  );
}

/** Holdings: the Crypto / Cash switch, the total and its bubble, the mix bar, then a line per coin. */
export function HoldingsSkeleton() {
  return (
    <Busy label="Loading holdings">
      <Card padded>
        <Skeleton width="100%" height={52} radius={radius.key} />
        <View style={styles.holdingsHead}>
          <Skeleton width={72} height={12} />
          <Skeleton width={140} height={36} radius={radius.full} />
        </View>
        <View style={styles.holdingsFigure}>
          <Skeleton width={150} height={32} />
        </View>
        <Skeleton width="100%" height={16} />
        <View style={styles.gap16}>
          {[0, 1].map((i) => (
            <View key={i} style={styles.legendRow}>
              <Skeleton width={10} height={10} radius={2} />
              <View style={styles.grow}>
                <Skeleton width={i === 0 ? '30%' : '40%'} height={14} />
              </View>
              <Skeleton width={80} height={14} />
            </View>
          ))}
        </View>
      </Card>
    </Busy>
  );
}

/** Messages: a dot, the tag and time, a title and two lines of body. */
export function InboxSkeleton() {
  return (
    <Busy label="Loading messages">
      <Card style={styles.clip}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={[styles.message, i > 0 && styles.rule]}>
            <View style={styles.dot}>
              <Skeleton width={8} height={8} radius={4} />
            </View>
            <View style={styles.grow}>
              <View style={styles.between}>
                <Skeleton width={72} height={11} />
                <Skeleton width={40} height={11} />
              </View>
              <Skeleton width="75%" height={16} style={styles.gap8} />
              <Skeleton width="100%" height={14} style={styles.gap8} />
              <Skeleton width="55%" height={14} style={styles.gap8} />
            </View>
          </View>
        ))}
      </Card>
    </Busy>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  row: { flexDirection: 'row', gap: 8 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  skip: { flex: 1 },
  approve: { flex: 1.618 },
  listRow: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  legendRow: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 8 },
  holdingsHead: { marginTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  holdingsFigure: { height: 40, marginTop: 4, marginBottom: 12, justifyContent: 'center' },
  message: { paddingHorizontal: 16, paddingVertical: 16, flexDirection: 'row', gap: 12 },
  dot: { width: 8, paddingTop: 2 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  gap16: { marginTop: 16 },
});
