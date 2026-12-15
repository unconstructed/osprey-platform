import { useMemo, useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';

import { unitLine, unitY, type Margins } from '../lib/chart';
import { formatUsd } from '../lib/format';
import { monthOf, normalisePoints, pointText, sessionDay, thinIndexes } from '../screens/strategies/stockMixes';
import { color, text } from '../theme';
import { ChartZoom, useTap, useZoomHeight, ZoomButton } from './ChartZoom';

// Test it first's chart: a mix against the S&P 500, week by week, on one dollar axis. Light theme, on a card: the
// mix is a solid ink line, the S&P 500 a dashed grey one, so the two never rest on colour alone. A finger on the chart
// reads out that week; the whole chart reads out its summary to a screen reader. Tap it to open it full screen.

const HEIGHT = 168;
/** The right gutter holds the dollar labels. */
const M: Margins = { top: 8, right: 68, bottom: 8, left: 0 };
const MIX = color.ink;
const SP500 = color.ink2;
const DASH = '5 4';
/** About one point every 3 pt: more would only draw a scribble. */
const PT_PER_POINT = 3;
/** What sits around the enlarged chart's lines: the header, the legend, the readout and the months. */
const ZOOM_AROUND = 200;

type Point = { at: string; mix: number; sp500: number };

type Props = {
  points: readonly Point[];
  /** Where both lines start: a faint dashed rule marks it. */
  startUsd: number;
  /** What the chart shows, for a screen reader (chartLabel). */
  label: string;
  mixName?: string;
  benchmarkName?: string;
  style?: StyleProp<ViewStyle>;
};

export function TwoLineChart({ mixName = 'Your mix', benchmarkName = 'S&P 500', style, ...props }: Props) {
  const [zoom, setZoom] = useState(false);
  const big = useZoomHeight(ZOOM_AROUND);
  const names = { mixName, benchmarkName };
  return (
    <>
      <Plot {...props} {...names} style={style} height={HEIGHT} onExpand={() => setZoom(true)} />
      <ChartZoom visible={zoom} title={`${mixName} vs ${benchmarkName}`} onClose={() => setZoom(false)}>
        {zoom ? <Plot {...props} {...names} height={big} /> : null}
      </ChartZoom>
    </>
  );
}

function Plot({
  points,
  startUsd,
  label,
  mixName,
  benchmarkName,
  style,
  height,
  onExpand,
}: Omit<Props, 'mixName' | 'benchmarkName'> & { mixName: string; benchmarkName: string; height: number; onExpand?: () => void }) {
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  const area = useRef<ComponentRef<typeof View>>(null);
  const box = useRef({ x: 0, width: 1 });

  const shown = useMemo(() => {
    const ok = points.filter((p) => Number.isFinite(p.mix) && Number.isFinite(p.sp500));
    const room = Math.max(2, Math.floor((width - M.left - M.right) / PT_PER_POINT));
    return width > 0 ? thinIndexes(ok.length, room).map((i) => ok[i]) : ok;
  }, [points, width]);
  const n = useMemo(() => normalisePoints(shown), [shown]);
  const lines = useMemo(
    () => (width > 0 && n.at.length > 1 ? { mix: unitLine(n.mix, width, height, M), sp500: unitLine(n.sp500, width, height, M) } : null),
    [n, width, height],
  );
  const ready = lines !== null;
  const marker = ready && at !== null ? Math.min(at, shown.length - 1) : null;

  // The dollar labels: the highest and lowest of both lines, and the start when it sits clear of them.
  const scale = (v: number) => (n.max > n.min ? (v - n.min) / (n.max - n.min) : 0.5);
  const startY = unitY(scale(startUsd), height, M);
  const topY = unitY(1, height, M);
  const bottomY = unitY(0, height, M);
  const ticks = [
    { y: topY, v: n.max },
    ...(Math.abs(startY - topY) > 18 && Math.abs(startY - bottomY) > 18 ? [{ y: startY, v: startUsd }] : []),
    { y: bottomY, v: n.min },
  ];

  const pickAt = (pageX: number) => {
    if (!ready) return;
    const share = (pageX - box.current.x - M.left) / Math.max(1, box.current.width - M.left - M.right);
    setAt(Math.max(0, Math.min(shown.length - 1, Math.round(share * (shown.length - 1)))));
  };
  const tap = useTap(onExpand);
  const touch = {
    onStartShouldSetResponder: () => ready,
    onMoveShouldSetResponder: () => ready,
    onResponderGrant: (e: GestureResponderEvent) => {
      tap.grant(e);
      const pageX = e.nativeEvent.pageX;
      area.current?.measure((_x, _y, w, _h, left) => {
        box.current = { x: left, width: w };
        pickAt(pageX);
      });
    },
    onResponderMove: (e: GestureResponderEvent) => {
      tap.move(e);
      pickAt(e.nativeEvent.pageX);
    },
    onResponderRelease: () => {
      setAt(null);
      tap.release();
    },
    onResponderTerminate: () => {
      setAt(null);
      tap.cancel();
    },
    // Scrolling the page wins over a drag that is mostly up or down.
    onResponderTerminationRequest: () => true,
  };

  const readAt = shown[marker ?? shown.length - 1];
  const mx = marker !== null && lines ? { x: lines.mix.points[marker].x, mix: lines.mix.points[marker].y, sp500: lines.sp500.points[marker].y } : null;

  return (
    <View style={style}>
      <View style={styles.head}>
        <View style={styles.legend} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Key name={mixName} tint={MIX} />
          <Key name={benchmarkName} tint={SP500} dashed />
        </View>
        {onExpand ? <ZoomButton onPress={onExpand} /> : null}
      </View>
      <View accessible accessibilityRole="image" accessibilityLabel={label}>
        {readAt ? (
          <View style={styles.read} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Text style={text.small}>{marker === null ? `${sessionDay(readAt.at)} · end` : sessionDay(readAt.at)}</Text>
            <Text style={[text.readout, styles.readValues]} numberOfLines={1}>
              {pointText(readAt, mixName)}
            </Text>
          </View>
        ) : null}
        <View ref={area} style={[styles.plot, { height }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} {...touch}>
          {lines ? (
            <Svg width={width} height={height}>
              <Line x1={0} x2={width - M.right} y1={topY} y2={topY} stroke={color.line} strokeWidth={1} />
              <Line x1={0} x2={width - M.right} y1={bottomY} y2={bottomY} stroke={color.line} strokeWidth={1} />
              <Line x1={0} x2={width - M.right} y1={startY} y2={startY} stroke={color.ink2} strokeOpacity={0.4} strokeWidth={1} strokeDasharray="2 4" />
              <Path d={lines.sp500.d} stroke={SP500} strokeWidth={2} strokeDasharray={DASH} strokeLinejoin="round" fill="none" />
              <Path d={lines.mix.d} stroke={MIX} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
              {mx ? (
                <>
                  <Line x1={mx.x} x2={mx.x} y1={M.top} y2={height - M.bottom} stroke={color.ink} strokeOpacity={0.35} strokeWidth={1} />
                  <Circle cx={mx.x} cy={mx.sp500} r={4} fill={SP500} stroke={color.surface} strokeWidth={2} />
                  <Circle cx={mx.x} cy={mx.mix} r={4.5} fill={MIX} stroke={color.surface} strokeWidth={2} />
                </>
              ) : null}
            </Svg>
          ) : (
            <View style={{ height }} />
          )}
          {lines
            ? ticks.map((t) => (
                <Text key={t.v === startUsd ? 'start' : t.y === topY ? 'top' : 'bottom'} style={[text.readout, styles.tick, { top: t.y - 8 }]} numberOfLines={1}>
                  {formatUsd(t.v, 0)}
                </Text>
              ))
            : null}
        </View>
        {shown.length > 1 ? (
          <View style={styles.axis} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Text style={text.readout}>{monthOf(shown[0].at)}</Text>
            <Text style={text.readout}>{monthOf(shown[shown.length - 1].at)}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** One line of the legend: a short stroke in the line's tint (dashed for the S&P 500) and its name. */
function Key({ name, tint, dashed = false }: { name: string; tint: string; dashed?: boolean }) {
  return (
    <View style={styles.key}>
      <Svg width={22} height={8}>
        <Line x1={1} x2={21} y1={4} y2={4} stroke={tint} strokeWidth={2} strokeDasharray={dashed ? DASH : undefined} strokeLinecap="round" />
      </Svg>
      <Text style={[text.readout, styles.keyText]}>{name}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 32 },
  legend: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  key: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  keyText: { color: color.ink },
  read: { marginTop: 8 },
  readValues: { marginTop: 2, color: color.ink },
  plot: { marginTop: 8 },
  tick: { position: 'absolute', right: 0, width: M.right - 8, textAlign: 'right' },
  axis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4, paddingRight: M.right },
});
