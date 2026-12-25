import { useEffect, useRef, useState, type ComponentRef, type Ref, type RefObject } from 'react';
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { color, font, radius, text } from '../theme';
import { Icon } from './Icon';
import { Tap } from './ui';

// A labelled text field: the label always visible above the box (never a
// placeholder standing in for it), a clear focus border, and one line under the box
// for an error or a hint. Validate on blur; once a field shows an error, validate as
// the person types so it clears the moment it is fixed.

export type FieldProps = Omit<TextInputProps, 'style' | 'value' | 'onChangeText'> & {
  label: string;
  /** Also the base of the label's and message's ids. */
  nativeID: string;
  /** Shown before the input, like "$". */
  prefix?: string;
  /** Shown after the input, like "%". */
  suffix?: string;
  value: string;
  onChangeText: (value: string) => void;
  error?: string | null;
  hint?: string | null;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  /** 'amount' (default): big light figures in a 56 box. 'text': body text in a 48 box. */
  size?: 'amount' | 'text';
  /** The label is only read out (another control above shows it). */
  hideLabel?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Field({
  label,
  nativeID,
  prefix,
  suffix,
  value,
  onChangeText,
  onBlur,
  onFocus,
  error,
  hint,
  inputRef,
  size = 'amount',
  hideLabel = false,
  style,
  ...rest
}: FieldProps) {
  const [focused, setFocused] = useState(false);
  const labelId = `${nativeID}-label`;
  const errorId = `${nativeID}-error`;
  const hintId = `${nativeID}-hint`;
  const shownHint = error ? null : hint || null;

  // VoiceOver has no live regions: say a new error out loud when it appears.
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (Platform.OS === 'ios' && error && error !== announced.current) AccessibilityInfo.announceForAccessibility(error);
    announced.current = error || null;
  }, [error]);

  return (
    <View style={style}>
      {hideLabel ? null : (
        <Text nativeID={labelId} style={[text.label, styles.label]}>
          {label}
        </Text>
      )}
      <View style={[styles.box, size === 'text' && styles.boxText, error ? styles.boxError : focused ? styles.boxFocused : styles.boxIdle]}>
        {prefix ? <Text style={styles.prefix}>{prefix}</Text> : null}
        <TextInput
          placeholderTextColor={color.ink2}
          {...rest}
          ref={inputRef}
          nativeID={nativeID}
          value={value}
          onChangeText={onChangeText}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          accessibilityLabel={label}
          accessibilityLabelledBy={hideLabel ? undefined : labelId}
          aria-labelledby={hideLabel ? undefined : labelId}
          {...(Platform.OS === 'web'
            ? {
                'aria-invalid': !!error,
                'aria-describedby': error ? errorId : shownHint ? hintId : undefined,
                // Lets the page's focus CSS skip this input: the box's border is its focus ring.
                dataSet: { field: 'true' },
              }
            : { accessibilityHint: error || shownHint || undefined })}
          style={[styles.input, size === 'text' && styles.inputText]}
        />
        {suffix ? <Text style={text.readout}>{suffix}</Text> : null}
      </View>
      {shownHint ? (
        <Text nativeID={hintId} style={[text.readout, styles.message]}>
          {shownHint}
        </Text>
      ) : null}
      {/* Always mounted, so a screen reader is already listening when the first error arrives. */}
      <Text
        nativeID={errorId}
        style={[text.readout, styles.error, error ? styles.message : styles.empty]}
        accessibilityLiveRegion="polite"
        aria-live="polite"
      >
        {error || ''}
      </Text>
    </View>
  );
}

type InputRef = ComponentRef<typeof TextInput>;

/**
 * A search box: its label above it, a magnifier inside, and a clear button once
 * something is typed. Body-size text (16, so iOS Safari never zooms in), the search
 * key on the keyboard, no autocorrect, and Escape clears it on the web. It narrows
 * as you type, so there's nothing to validate.
 */
export function SearchField({
  label,
  nativeID,
  value,
  onChangeText,
  placeholder,
  inputRef,
  hideLabel = false,
  style,
}: {
  label: string;
  nativeID: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  inputRef?: RefObject<InputRef | null>;
  /** Not printed (screen readers still read it): the placeholder says it. */
  hideLabel?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const [focused, setFocused] = useState(false);
  const own = useRef<InputRef>(null);
  const ref = inputRef ?? own;
  const labelId = `${nativeID}-label`;
  const clear = () => {
    onChangeText('');
    // Web: keyboard focus goes back to the box, not to the top of the page. Phones: no keyboard popping up.
    if (Platform.OS === 'web') ref.current?.focus();
  };
  return (
    <View style={style}>
      {hideLabel ? null : (
        <Text nativeID={labelId} style={[text.label, styles.label]}>
          {label}
        </Text>
      )}
      <View style={[styles.searchBox, focused ? styles.searchFocused : styles.searchIdle]}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <Icon name="search" size={20} color={color.ink2} />
        </View>
        <TextInput
          ref={ref}
          nativeID={nativeID}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={color.ink2}
          inputMode="search"
          enterKeyHint="search"
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyPress={(e) => {
            if (e.nativeEvent.key === 'Escape' && value) onChangeText('');
          }}
          accessibilityLabel={label}
          aria-labelledby={hideLabel ? undefined : labelId}
          // The box's border is the focus ring, as in Field.
          {...(Platform.OS === 'web' ? { dataSet: { field: 'true' } } : null)}
          style={styles.searchInput}
        />
        {value ? (
          <Tap feedback="highlight" haptic="select" onPress={clear} accessibilityRole="button" accessibilityLabel="Clear search" style={styles.clear}>
            <Icon name="close" size={16} color={color.ink} />
          </Tap>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { marginBottom: 6 },
  box: {
    height: 56,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  // The thicker borders take 1 off the padding, so the text never shifts.
  boxIdle: { borderWidth: 1, borderColor: color.borderStrong, paddingHorizontal: 16 },
  boxFocused: { borderWidth: 2, borderColor: color.ink, paddingHorizontal: 15 },
  boxError: { borderWidth: 2, borderColor: color.loss, paddingHorizontal: 15 },
  boxText: { height: 48 },
  prefix: { fontFamily: font.light, fontSize: 25, lineHeight: 32, color: color.ink2 },
  input: {
    flex: 1,
    // An <input> on the web won't shrink below about 20 characters without this.
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 0,
    fontFamily: font.light,
    // 16 or more stops iOS Safari zooming in on focus.
    fontSize: 25,
    color: color.ink,
    fontVariant: ['tabular-nums'],
    // The box's own border is the focus indicator.
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : null),
  },
  inputText: { fontFamily: font.regular, fontSize: 16, fontVariant: [] },
  message: { marginTop: 8 },
  // An empty line can still take a line's height on Android.
  empty: { height: 0 },
  error: { color: color.loss },
  searchBox: {
    height: 48,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  // The clear button sits flush with the right edge; the thicker border takes 1 off each side.
  searchIdle: { borderWidth: 1, borderColor: color.borderStrong, paddingLeft: 12, paddingRight: 1 },
  searchFocused: { borderWidth: 2, borderColor: color.ink, paddingLeft: 11, paddingRight: 0 },
  searchInput: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 0,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.ink,
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : null),
  },
  clear: { width: 44, height: 44, borderRadius: radius.md - 2, alignItems: 'center', justifyContent: 'center' },
});
