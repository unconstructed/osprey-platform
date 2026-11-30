import { useEffect, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Line } from 'react-native-svg';

import type { ApiQuery } from '../api/hooks';
import { useLoop } from '../hooks/motion';
import { checkAmount, formatOption } from '../lib/format';
import { overlays } from '../nav/nav';
import { card, color, font, glow, radius, text } from '../theme';
import { Icon, type IconName } from './Icon';

export { ToastProvider, useToast } from '../state/toast';

/** Words the app uses everywhere for things that aren't real yet. */
export const PLACEHOLDER_NOTE = 'Placeholder, not tested by the lab';
export const NO_BACKTEST = 'No backtest yet';
export const PRETEND_TRADE = 'Pretend trade, no blockchain record';

/** Height of a section's label row plus the gap below it. */
export const SECTION_HEAD = 24;

/** Vellum card. Ornament may show through it, but never sits under a label. */
export function Card({
  children,
  padded = false,
  style,
}: {
  children: ReactNode;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[card.base, padded && card.padded, style]}>{children}</View>;
}

/** A numbered label: "01 — BALANCE". */
export function Label({ n, title, dark = false }: { n: string; title: string; dark?: boolean }) {
  return (
    <View style={styles.label}>
      <Text style={[text.label, text.labelStrong, dark && { color: color.onDisplay }]}>{n}</Text>
      <View style={[styles.labelRule, { backgroundColor: dark ? color.onDisplay2 : color.ink2 }]} />
      <Text style={[text.label, dark && { color: color.onDisplay2 }]}>{title}</Text>
    </View>
  );
}

/** Small status text on the right of a label row, with an optional light. */
export function Meta({ children, led, dark = false }: { children: string; led?: ReactNode; dark?: boolean }) {
  return (
    <View style={styles.meta}>
      {led}
      <Text style={[text.label, dark && { color: color.onDisplay2 }]}>{children}</Text>
    </View>
  );
}

/** Status light. Lit means live; an empty ring means off. */
export function Led({
  on,
  size = 6,
  tint = color.accent,
  blink = false,
  still = false,
}: {
  on: boolean;
  size?: number;
  tint?: string;
  blink?: boolean;
  still?: boolean;
}) {
  const animate = on && blink && !still;
  const t = useLoop(1400, animate);
  const opacity = animate ? t.interpolate({ inputRange: [0, 0.5, 0.5001, 1], outputRange: [1, 1, 0.2, 0.2] }) : 1;
  return (
    <Animated.View
      style={[
        { width: size, height: size, borderRadius: size / 2, opacity },
        on ? { backgroundColor: tint, boxShadow: glow(tint) } : { borderWidth: 1.5, borderColor: color.ink2 },
      ]}
    />
  );
}

/** A section: numbered label, dotted leader, status, then its card. */
export function Section({
  n,
  title,
  meta,
  children,
  onLayout,
}: {
  n: string;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  return (
    <View style={styles.section} onLayout={onLayout}>
      <View style={styles.sectionHead} accessibilityRole="header">
        <Label n={n} title={title} />
        <View style={styles.leader}>
          <Svg width="100%" height={1}>
            <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color.ink2} strokeWidth={1} strokeDasharray="1 3" />
          </Svg>
        </View>
        {meta}
      </View>
      {children}
    </View>
  );
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'ink';
const VARIANTS: Record<Variant, { bg: string; fg: string; border?: string }> = {
  primary: { bg: color.accent, fg: color.accentInk },
  secondary: { bg: color.surface, fg: color.ink, border: color.line },
  danger: { bg: color.loss, fg: color.onDisplay },
  ghost: { bg: color.sunk, fg: color.ink },
  ink: { bg: color.ink, fg: color.onDisplay },
};

/**
 * 48 pt button. primary (orange: the one action), secondary, danger; ghost and ink as before.
 * `disabledReason` turns it off and says why under it. `loading` shows a spinner and blocks taps.
 * Pass `toggledOn` to make it a toggle that turns orange while on.
 */
export function Button({
  label,
  icon,
  variant = 'secondary',
  onPress,
  disabled = false,
  disabledReason,
  loading = false,
  toggledOn,
  style,
}: {
  label: string;
  icon?: IconName;
  variant?: Variant;
  onPress: () => void;
  disabled?: boolean;
  disabledReason?: string | null;
  loading?: boolean;
  toggledOn?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { bg, fg, border } = toggledOn ? VARIANTS.primary : VARIANTS[variant];
  const isToggle = toggledOn !== undefined;
  const off = disabled || !!disabledReason;
  const blocked = off || loading;
  return (
    <View style={style}>
      <Pressable
        onPress={onPress}
        disabled={blocked}
        accessibilityRole={isToggle ? 'togglebutton' : 'button'}
        accessibilityLabel={disabledReason ? `${label}. ${disabledReason}` : label}
        accessibilityState={isToggle ? { disabled: blocked, checked: toggledOn, busy: loading } : { disabled: blocked, busy: loading }}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: bg },
          border ? { borderWidth: 1, borderColor: border } : null,
          off && styles.disabled,
          pressed && !blocked && styles.pressed,
        ]}
      >
        {loading ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} color={fg} /> : null}
        <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
      </Pressable>
      {disabledReason ? <Text style={[text.fine, styles.reason]}>{disabledReason}</Text> : null}
    </View>
  );
}

/** A dollar amount: "$" and a number pad. `onChange` gets the text and the amount (null while it isn't valid). */
export function AmountField({
  label,
  value,
  onChange,
  min,
  max,
  hint,
  autoFocus = false,
  disabled = false,
  hideLabel = false,
}: {
  label: string;
  value: string;
  onChange: (text: string, usd: number | null) => void;
  /** Smallest allowed (default: anything above $0). */
  min?: number;
  max?: number;
  hint?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** The label is only read out (another control above shows it). */
  hideLabel?: boolean;
}) {
  const { error } = checkAmount(value, { min, max });
  return (
    <View>
      {hideLabel ? null : <Text style={text.label}>{label}</Text>}
      <View style={[styles.amountBox, error ? styles.fieldError : null, disabled && styles.disabled]}>
        <Text style={styles.amountSign}>$</Text>
        <TextInput
          value={value}
          onChangeText={(t) => onChange(t, checkAmount(t, { min, max }).usd)}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder="0.00"
          placeholderTextColor={color.chartDim}
          autoFocus={autoFocus}
          editable={!disabled}
          accessibilityLabel={label}
          style={styles.amountInput}
        />
      </View>
      {error ? <Text style={[text.fine, styles.errorText]}>{error}</Text> : hint ? <Text style={[text.fine, styles.gap4]}>{hint}</Text> : null}
    </View>
  );
}

/** An amount that may be left off: "No limit" or "Set a limit", then the amount. Off means none. */
export function OptionalAmountField({
  label,
  on,
  onToggle,
  value,
  onChange,
  offLabel,
  onLabel,
  min,
  max,
  hint,
}: {
  label: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  value: string;
  onChange: (text: string) => void;
  /** "No limit". */
  offLabel: string;
  /** "Set a limit". */
  onLabel: string;
  min?: number;
  max?: number;
  hint?: string;
}) {
  return (
    <View>
      <Choice
        label={label}
        options={['off', 'on'] as const}
        value={on ? 'on' : 'off'}
        onChange={(v) => onToggle(v === 'on')}
        format={(v) => (v === 'on' ? onLabel : offLabel)}
      />
      {on ? (
        <View style={styles.gap8}>
          <AmountField label={label} value={value} onChange={(t) => onChange(t)} min={min} max={max} hideLabel />
        </View>
      ) : null}
      {hint ? <Text style={[text.fine, styles.gap4]}>{hint}</Text> : null}
    </View>
  );
}

/** A line of text, such as a bank's name. */
export function TextField({
  label,
  value,
  onChange,
  placeholder,
  keyboardType,
  maxLength,
  error,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  error?: string | null;
}) {
  return (
    <View>
      <Text style={text.label}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={color.chartDim}
        keyboardType={keyboardType}
        maxLength={maxLength}
        accessibilityLabel={label}
        style={[styles.textField, error ? styles.fieldError : null]}
      />
      {error ? <Text style={[text.fine, styles.errorText]}>{error}</Text> : null}
    </View>
  );
}

/**
 * Pick one of a few values, such as a setting's steps. Values show with their unit ("5%", "12 hours"); null shows
 * as "Off". Pass `format` for other labels.
 */
export function Choice<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
  unit = '',
  format,
  disabled = false,
}: {
  label?: string;
  options: readonly T[];
  value: T | undefined;
  onChange: (value: T) => void;
  unit?: string;
  format?: (value: T) => string;
  disabled?: boolean;
}) {
  return (
    <View>
      {label ? <Text style={[text.label, styles.choiceLabel]}>{label}</Text> : null}
      <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const selected = option === value;
          const name = format ? format(option) : formatOption(option, unit);
          return (
            <Pressable
              key={String(option)}
              onPress={() => onChange(option)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled }}
              style={[styles.choice, selected && styles.choiceOn, disabled && styles.disabled]}
            >
              <Text style={[styles.choiceText, selected && styles.choiceTextOn]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** An on/off switch with its label. */
export function Toggle({
  label,
  value,
  onChange,
  hint,
  disabled = false,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={() => onChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      style={[styles.toggleRow, disabled && styles.disabled]}
    >
      <View style={styles.grow}>
        <Text style={text.name}>{label}</Text>
        {hint ? <Text style={[text.fine, styles.gap4]}>{hint}</Text> : null}
      </View>
      <View style={[styles.track, value && styles.trackOn]}>
        <View style={[styles.knob, value && styles.knobOn]} />
      </View>
    </Pressable>
  );
}

/** One line in a list card: a label (and detail), a value, and a chevron when it opens something. */
export function Row({
  label,
  value,
  detail,
  onPress,
  chevron,
  first = false,
  right,
}: {
  label: string;
  value?: string;
  detail?: string;
  onPress?: () => void;
  /** Defaults to true when the row opens something. */
  chevron?: boolean;
  /** The first row in its card has no rule above it. */
  first?: boolean;
  /** Something other than text on the right, such as a badge. */
  right?: ReactNode;
}) {
  const showChevron = chevron ?? !!onPress;
  const body = (
    <>
      <View style={styles.grow}>
        <Text style={text.name} numberOfLines={2}>
          {label}
        </Text>
        {detail ? <Text style={[text.fine, styles.gap4]}>{detail}</Text> : null}
      </View>
      {right}
      {value !== undefined ? <Text style={[text.number, styles.rowValue]}>{value}</Text> : null}
      {showChevron ? <Icon name="chevron" color={color.ink2} size={20} /> : null}
    </>
  );
  const rowStyle = [styles.row, !first && styles.rule];
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [...rowStyle, pressed && styles.rowPressed]}>
      {body}
    </Pressable>
  ) : (
    <View style={rowStyle}>{body}</View>
  );
}

/** A yes-or-no sheet from the bottom. `danger` makes the confirm button red. */
export function ConfirmSheet({
  visible,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
  children,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  useEffect(() => {
    if (!visible) return;
    overlays.open++;
    return () => {
      overlays.open--;
    };
  }, [visible]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel={cancelLabel} />
        <View style={styles.sheet} accessibilityViewIsModal>
          <Text style={text.heading} accessibilityRole="header">
            {title}
          </Text>
          {body ? <Text style={[text.body, styles.gap8]}>{body}</Text> : null}
          {children ? <View style={styles.gap16}>{children}</View> : null}
          <View style={styles.sheetButtons}>
            <Button label={cancelLabel} variant="secondary" onPress={onCancel} style={styles.grow} />
            <Button label={confirmLabel} variant={danger ? 'danger' : 'primary'} onPress={onConfirm} loading={busy} style={styles.grow} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** A request that failed: its message and a Retry. */
export function ErrorBox({ error, onRetry, retrying = false }: { error: { message: string } | string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <Card padded>
      <View style={styles.errorHead}>
        <Led on tint={color.loss} />
        <Text style={text.label}>{"Didn't work"}</Text>
      </View>
      <Text style={[text.body, styles.gap8, { color: color.ink }]}>{typeof error === 'string' ? error : error.message}</Text>
      {onRetry ? <Button label="Retry" variant="secondary" onPress={onRetry} loading={retrying} style={styles.gap16} /> : null}
    </Card>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <Card padded style={styles.loading}>
      <ActivityIndicator size="small" color={color.ink2} />
      <Text style={text.label}>{label}</Text>
    </Card>
  );
}

/** Nothing here yet, said plainly, with an optional way forward. */
export function Empty({ title, body, action }: { title: string; body?: string; action?: { label: string; onPress: () => void } }) {
  return (
    <Card padded>
      <Text style={text.heading}>{title}</Text>
      {body ? <Text style={[text.body, styles.gap8]}>{body}</Text> : null}
      {action ? <Button label={action.label} variant="secondary" onPress={action.onPress} style={styles.gap16} /> : null}
    </Card>
  );
}

/**
 * The usual three states of a useApi() result: Loading, ErrorBox with Retry, or `children(data)`.
 * If a refresh fails while there is data, the data stays with a note above it.
 */
export function Loaded<T>({ q, children, label }: { q: ApiQuery<T>; children: (data: T) => ReactNode; label?: string }) {
  if (q.data !== undefined) {
    return (
      <>
        {q.error ? <Text style={[text.fine, styles.stale]}>{`Not up to date: ${q.error.message}`}</Text> : null}
        {children(q.data)}
      </>
    );
  }
  if (q.error) return <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />;
  return q.loading ? <Loading label={label} /> : null;
}

/** Marks a placeholder: a strategy, a range, a level's numbers. */
export function PlaceholderBadge({ label = 'Placeholder' }: { label?: string }) {
  return (
    <View style={[styles.badge, styles.placeholder]} accessibilityLabel={label === 'Placeholder' ? PLACEHOLDER_NOTE : label}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

export type TradeMode = 'now' | 'auto' | 'approve';
const MODE_LABEL: Record<TradeMode, string> = { now: 'Now', auto: 'Auto-trade', approve: 'Approve each' };
const MODE_TINT: Record<TradeMode, string> = { now: color.ink2, auto: color.accent, approve: color.mustard };

/** How a strategy, rule or buy trades: now, on its own (Auto-trade), or after your yes (Approve each trade). */
export function ModeBadge({ mode }: { mode: TradeMode }) {
  return (
    <View style={[styles.badge, styles.modeBadge]}>
      <Led on={mode !== 'now'} size={5} tint={MODE_TINT[mode]} />
      <Text style={styles.badgeText}>{MODE_LABEL[mode]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  labelRule: { width: 12, height: 1 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  section: { marginTop: 32 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', height: 16, marginBottom: 8 },
  leader: { flex: 1, height: 1, marginHorizontal: 12, opacity: 0.4 },
  button: {
    height: 48,
    paddingHorizontal: 16,
    borderRadius: radius.inner,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonText: { fontFamily: font.medium, fontSize: 16 },
  disabled: { opacity: 0.4 },
  pressed: { transform: [{ translateY: 1 }] },
  reason: { marginTop: 4 },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  amountBox: {
    marginTop: 4,
    height: 56,
    paddingHorizontal: 16,
    borderRadius: radius.inner,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  amountSign: { fontFamily: font.medium, fontSize: 25, color: color.ink2 },
  amountInput: { flex: 1, minWidth: 0, height: 54, fontFamily: font.medium, fontSize: 25, color: color.ink },
  textField: {
    marginTop: 4,
    height: 48,
    paddingHorizontal: 16,
    borderRadius: radius.inner,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.ink,
  },
  fieldError: { borderColor: color.loss },
  errorText: { marginTop: 4, color: color.loss },
  choiceLabel: { marginBottom: 4 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, padding: 2, borderRadius: 24, backgroundColor: color.sunk, alignSelf: 'flex-start' },
  choice: { height: 44, minWidth: 52, paddingHorizontal: 12, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  choiceOn: { backgroundColor: color.ink },
  choiceText: { fontFamily: font.monoMedium, fontSize: 12, letterSpacing: 0.24, color: color.ink2 },
  choiceTextOn: { color: color.onDisplay },
  toggleRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16 },
  track: { width: 48, height: 28, borderRadius: 14, padding: 3, backgroundColor: color.sunk, borderWidth: 1, borderColor: color.line },
  trackOn: { backgroundColor: color.accent, borderColor: color.accent },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: color.surface, boxShadow: '0 1px 2px rgba(26,26,24,0.25)' },
  knobOn: { transform: [{ translateX: 20 }] },
  row: { minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  rowPressed: { backgroundColor: color.sunk },
  rowValue: { textAlign: 'right' },
  backdrop: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(26,26,24,0.4)' },
  sheet: {
    width: '100%',
    maxWidth: 480,
    padding: 24,
    paddingBottom: 32,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    backgroundColor: color.paper,
  },
  sheetButtons: { flexDirection: 'row', gap: 8, marginTop: 24 },
  errorHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stale: { marginBottom: 8, color: color.loss },
  badge: { height: 20, paddingHorizontal: 8, borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  placeholder: { backgroundColor: 'rgba(226,174,54,0.28)', borderWidth: 1, borderColor: color.mustard },
  modeBadge: { backgroundColor: color.sunk },
  badgeText: { fontFamily: font.monoMedium, fontSize: 10, lineHeight: 12, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
});
