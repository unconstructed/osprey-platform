import type { Strategy } from '@osprey/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';

import { Icon } from '../../components/Icon';
import { Appear, Tap } from '../../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { useLayout } from '../../hooks/layout';
import { color, duration, ease, font, radius, shadow, text } from '../../theme';
import { strategyDoes, type MixPreview } from './logic';
import { MixBar } from './parts';
import { dipPicture, EXAMPLE_USD, pictureLayout, pictureWords, type Picture, type PicturePoint } from './picture';

/** Folded on one card, folded on the next one opened too (until the app restarts). */
let startOpen = true;

/**
 * "What it does": a rule or strategy in a sentence on the dark display card, with its picture above it (a RulePicture,
 * a MixBar) that folds away under a caret. It follows the settings as they change.
 */
export function WhatItDoes({ summary, detail, picture, style }: { summary: string; detail?: string | null; picture?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { cardPad } = useLayout();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(startOpen);
  const [turn] = useState(() => new Animated.Value(startOpen ? 1 : 0));
  useEffect(() => {
    Animated.timing(turn, { toValue: open ? 1 : 0, duration: reduced ? 0 : duration.toggle, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }).start();
  }, [open, reduced, turn]);
  const toggle = () => {
    startOpen = !open;
    setOpen(!open);
  };
  const head = <Text style={[text.label, styles.dim, styles.grow]}>What it does</Text>;
  return (
    <View style={[styles.card, { padding: cardPad }, style]}>
      {picture ? (
        <Tap
          dark
          onPress={toggle}
          feedback="highlight"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`What it does, ${open ? 'hide' : 'show'} the picture`}
          style={styles.head}
        >
          {head}
          <Text style={[text.label, styles.dim]}>{open ? 'Hide' : 'Picture'}</Text>
          <Animated.View style={{ transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) }] }}>
            <Icon name="chevronDown" color={color.onDisplay2} size={18} />
          </Animated.View>
        </Tap>
      ) : (
        head
      )}
      {picture && open ? <Appear style={styles.picture}>{picture}</Appear> : null}
      <Text style={[text.body, styles.on, !(picture && open) && styles.gap8]}>{summary}</Text>
      {detail ? <Text style={[text.fine, styles.dim, styles.gap8]}>{detail}</Text> : null}
    </View>
  );
}

/** A strategy's "What it does": its sentence, over its drawing (the dip buyer) or a bar of what it holds. */
export function StrategyDoes({
  strategy,
  values,
  preview,
  usd = null,
  style,
}: {
  strategy: Pick<Strategy, 'own' | 'summary'>;
  values: Record<string, number>;
  preview: MixPreview;
  /** The money put in, for the dip buyer's dollars; an example amount until it's known. */
  usd?: number | null;
  style?: StyleProp<ViewStyle>;
}) {
  const drawing = dipPicture(values, preview.parts.reduce((sum, p) => sum + p.share, 0), usd ?? EXAMPLE_USD);
  return (
    <WhatItDoes
      summary={strategyDoes(strategy, values, preview, usd)}
      picture={drawing ? <RulePicture picture={drawing} /> : preview.parts.length ? <MixBar dark preview={{ ...preview, caption: '' }} /> : undefined}
      style={style}
    />
  );
}

const W = 320;

/** The drawing: the price as one line, an orange dot where it buys and a ring where it sells. */
export function RulePicture({ picture }: { picture: Picture }) {
  const { points, height, path } = pictureLayout(picture, W);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={pictureWords(picture)}>
      <Svg width="100%" height={undefined} viewBox={`0 0 ${W} ${height}`} style={{ aspectRatio: W / height }}>
        {points.map((p, i) =>
          p.level || i === 0 ? <Line key={`l${i}`} x1={0} x2={W} y1={p.y} y2={p.y} stroke={color.onDisplay2} strokeOpacity={0.45} strokeWidth={1} strokeDasharray="1 5" /> : null,
        )}
        <Path d={path} fill="none" stroke={color.onDisplay} strokeWidth={2} />
        {points.map((p, i) => (
          <Mark key={i} p={p} next={points[i + 1]} />
        ))}
      </Svg>
      <Text style={[text.small, styles.dim, styles.note]}>{picture.note}</Text>
    </View>
  );
}

function Mark({ p, next }: { p: PicturePoint; next?: PicturePoint }) {
  // Labels sit on the outside of the line: under it on the way down, over it on the way up.
  const at =
    p.kind === 'start'
      ? { x: 0, y: next && next.y < p.y ? p.y + 20 : p.y - 10, textAnchor: 'start' as const }
      : p.kind === 'turn'
        ? { x: p.x, y: p.y - 10, textAnchor: 'middle' as const }
        : { x: p.x - 12, y: p.falling ? p.y + 14 : p.y - 3, textAnchor: 'end' as const };
  const quiet = p.kind === 'start' || p.kind === 'turn' || p.kind === 'end';
  const words = { ...at, fontFamily: font.mono, fontSize: 12 };
  return (
    <>
      {p.level ? (
        <SvgText x={W} y={p.y - 4} textAnchor="end" fontFamily={font.mono} fontSize={11} fill={color.onDisplay2}>
          {p.level}
        </SvgText>
      ) : null}
      {/* A dark edge under the words, where they cross a line. */}
      <SvgText {...words} fill={color.display} stroke={color.display} strokeWidth={5} strokeLinejoin="round">
        {p.label}
      </SvgText>
      <SvgText {...words} fill={quiet ? color.onDisplay2 : color.onDisplay}>
        {p.label}
      </SvgText>
      {p.kind === 'buy' ? <Circle cx={p.x} cy={p.y} r={6} fill={color.accent} /> : null}
      {p.kind === 'sell' ? <Circle cx={p.x} cy={p.y} r={5.5} fill={color.display} stroke={color.onDisplay} strokeWidth={2} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, backgroundColor: color.display, boxShadow: shadow.displayEdge },
  // A 44 pt target in the height of the label.
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginVertical: -12, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radius.sm },
  grow: { flex: 1 },
  picture: { marginTop: 8, marginBottom: 12 },
  on: { color: color.onDisplay },
  dim: { color: color.onDisplay2 },
  gap8: { marginTop: 8 },
  note: { marginTop: 4, textTransform: 'none', letterSpacing: 0 },
});
