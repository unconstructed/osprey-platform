import { useState, type ComponentRef, type Ref } from 'react';
import { Platform, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';

import { color, font, radius, text } from '../theme';
import { webOnly } from './ui';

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
  value: string;
  onChangeText: (value: string) => void;
  error?: string | null;
  hint?: string | null;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  style?: StyleProp<ViewStyle>;
};

export function Field({
  label,
  nativeID,
  prefix,
  value,
  onChangeText,
  onBlur,
  onFocus,
  error,
  hint,
  inputRef,
  style,
  ...rest
}: FieldProps) {
  const [focused, setFocused] = useState(false);
  const labelId = `${nativeID}-label`;
  const messageId = `${nativeID}-message`;
  const message = error || hint || null;
  return (
    <View style={style}>
      <Text nativeID={labelId} style={[text.label, styles.label]}>
        {label}
      </Text>
      <View style={[styles.box, error ? styles.boxError : focused ? styles.boxFocused : styles.boxIdle]}>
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
          accessibilityLabelledBy={labelId}
          aria-labelledby={labelId}
          {...webOnly({ 'aria-invalid': !!error, 'aria-describedby': message ? messageId : undefined })}
          style={styles.input}
        />
      </View>
      {error ? (
        <Text nativeID={messageId} style={[text.readout, styles.message, styles.error]} accessibilityLiveRegion="polite" aria-live="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text nativeID={messageId} style={[text.readout, styles.message]}>
          {hint}
        </Text>
      ) : null}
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
  message: { marginTop: 6 },
  error: { color: color.loss },
});
