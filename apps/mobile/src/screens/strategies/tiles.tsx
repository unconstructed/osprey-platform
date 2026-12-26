import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Field } from '../../components/Field';
import { Icon } from '../../components/Icon';
import { Sheet } from '../../components/Sheet';
import { Button, Choice, Row, Tap } from '../../components/ui';
import { formatOption } from '../../lib/format';
import { color, radius, text } from '../../theme';
import { mixName, nearPicks, numberProblem, parseNumber, type NumberRange } from './logic';

// Settings as small boxes: each shows its value, and a tap opens a sheet to change it. The sheet changes the form as
// you go, so the "What it does" card behind it is right when it closes.

type Opened = { open: string | null; setOpen: (key: string | null) => void };
const OpenedSetting = createContext<Opened | null>(null);

/**
 * Around a form and its "What it does" card: a setting's words in the sentence open the same sheet as its box. Boxes
 * and SettingSheets take part by their `id`, the setting's key. `onOpen`: also called as one opens (to show its box).
 */
export function TapToEdit({ onOpen, children }: { onOpen?: (key: string) => void; children: ReactNode }) {
  const [open, setKey] = useState<string | null>(null);
  const value = useMemo<Opened>(
    () => ({
      open,
      setOpen: (key) => {
        setKey(key);
        if (key !== null) onOpen?.(key);
      },
    }),
    [open, onOpen],
  );
  return <OpenedSetting.Provider value={value}>{children}</OpenedSetting.Provider>;
}

/** Opens a setting's sheet by its key; null outside a TapToEdit, where nothing can be changed. */
export const useOpenSetting = (): ((key: string) => void) | null => useContext(OpenedSetting)?.setOpen ?? null;

function useOpened(id: string | undefined): [boolean, (open: boolean) => void] {
  const shared = useContext(OpenedSetting);
  const own = useState(false);
  return id !== undefined && shared ? [shared.open === id, (on) => shared.setOpen(on ? id : null)] : own;
}

/** The boxes, three to a row. */
export function Tiles({ children }: { children: ReactNode }) {
  return <View style={styles.tiles}>{children}</View>;
}

type SheetBody = {
  /** The setting's key, for the words in "What it does" that open it. */
  id?: string;
  /** The sheet's title; the label when left off. */
  title?: string;
  /** One line on what it means, at the top of the sheet. */
  help?: string;
  /** The sheet's height, for one with a long list. */
  tall?: boolean;
  /** Stays in place above the sheet's body as that scrolls. */
  top?: ReactNode;
  /** Done waits, and says this instead. */
  blocked?: string;
  children: ReactNode;
};

function EditSheet({ open, onClose, title, help, tall, top, blocked, children }: Omit<SheetBody, 'title' | 'id'> & { open: boolean; onClose: () => void; title: string }) {
  return (
    <Sheet
      visible={open}
      onClose={onClose}
      kind={tall ? 'panel' : 'confirm'}
      title={title}
      snap={tall ? [0.94] : undefined}
      top={top}
      footer={<Button label={blocked ?? 'Done'} variant="secondary" onPress={onClose} disabled={!!blocked} />}
    >
      {help ? <Text style={[text.body, styles.help]}>{help}</Text> : null}
      {children}
    </Sheet>
  );
}

/** One box: its label over its value. `bad`: what's in it can't be used yet. `wide`: two boxes' room. `full`: a row of its own, with a chevron. */
export function SheetTile({ id, label, value, bad = false, wide = false, full = false, ...body }: SheetBody & { label: string; value: string; bad?: boolean; wide?: boolean; full?: boolean }) {
  const [open, setOpen] = useOpened(id);
  return (
    <>
      <Tap
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}${bad ? ', needs a change' : ''}. Change`}
        style={[styles.tile, wide && styles.wide, full && styles.full, bad && styles.bad]}
      >
        <Text style={[text.small, styles.label]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={[text.heading, bad && styles.badText]} numberOfLines={full ? 2 : 1}>
          {value}
        </Text>
        {full ? (
          <View style={styles.chevron} pointerEvents="none">
            <Icon name="chevron" color={color.ink2} size={20} />
          </View>
        ) : null}
      </Tap>
      <EditSheet {...body} title={body.title ?? label} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The longest name for a mix of your own (the API's mixnames.NAME_MAX). */
const NAME_MAX = 40;

/** What you call a mix of your own, on a row above its settings. `unnamed`: what it's called until you name it. */
export function NameTile({ value, onChange, unnamed }: { value: string; onChange: (name: string) => void; unnamed: string }) {
  const id = useId();
  return (
    <View style={styles.name}>
      <SheetTile label="Name" title="Name your mix" value={mixName(value, unnamed)} full>
        <Field label="Name" hideLabel size="text" nativeID={`mixname${id}`} value={value} onChangeText={onChange} placeholder={unnamed} maxLength={NAME_MAX} autoFocus returnKeyType="done" />
      </SheetTile>
    </View>
  );
}

/** The same as a row in a card: a label, its value and a chevron. */
export function SheetRow({ id, label, value, first, ...body }: SheetBody & { label: string; value?: string; first?: boolean }) {
  const [open, setOpen] = useOpened(id);
  return (
    <>
      <Row label={label} value={value} first={first} onPress={() => setOpen(true)} />
      <EditSheet {...body} title={body.title ?? label} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** A setting shown some other way on the page: only the sheet its words in "What it does" open. */
export function SettingSheet({ id, title, ...body }: SheetBody & { id: string; title: string }) {
  const [open, setOpen] = useOpened(id);
  return <EditSheet {...body} title={title} open={open} onClose={() => setOpen(false)} />;
}

export type NumberTileProps = {
  id?: string;
  label: string;
  title?: string;
  help?: string;
  unit?: string;
  options: readonly number[];
  recommended?: number;
  range: NumberRange;
  /** The field's text. */
  value: string;
  onChange: (text: string) => void;
  /** "Off": adds that pick, and lets the field stay empty. */
  offLabel?: string;
  /** What 0 is called, when 0 turns the setting off. */
  zeroLabel?: string;
  /** Printed before the value on the box: "+10%". */
  sign?: '+' | '−';
  wide?: boolean;
};

/** Hours on a pick, short enough for a box: "6 h", "24 h", "3 days". */
const hoursText = (h: number): string => (h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} h`);

/** A number as a box: its sheet has a few picks near ours, minus and plus, and a field for any other value. */
export function NumberTile({ id: key, label, title, help, unit = '', options, recommended, range, value, onChange, offLabel, zeroLabel, sign, wide }: NumberTileProps) {
  const id = useId();
  const n = parseNumber(value, range);
  const off = offLabel !== undefined && value.trim() === '';
  const name = (o: number | null): string =>
    o === null ? (offLabel ?? 'Off') : o === 0 && zeroLabel ? zeroLabel : unit === 'hours' ? hoursText(o) : unit === 'trading days' ? formatOption(o, 'days') : formatOption(o, unit);
  const bad = n === null && !off;
  const near = nearPicks(options, recommended);
  const picks: (number | null)[] = offLabel !== undefined ? [null, ...near] : near;
  const step = (by: number) => {
    const from = n ?? recommended ?? near[0] ?? range.min;
    const next = Math.min(range.max, Math.max(range.min, off ? from : from + by));
    onChange(String(Number(next.toFixed(range.decimals ?? 0))));
  };
  const full = unit === '%' ? 'percent' : unit;
  const days = unit === 'hours' && n !== null && n >= 48 && n % 24 !== 0 ? `${n} hours is ${formatOption(Math.round(n / 2.4) / 10, 'days')}` : null;
  const hint = [
    recommended !== undefined ? `We suggest ${name(recommended)}` : null,
    `${range.min} to ${range.max}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}${range.off ? ', 0 is off' : ''}${offLabel !== undefined ? ', or blank' : ''}`,
    days,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <SheetTile id={key} label={label} title={title} help={help} value={bad ? value.trim() || 'Not set' : `${n ? (sign ?? '') : ''}${name(off ? null : n)}`} bad={bad} wide={wide}>
      <View style={styles.stepper}>
        <Step icon="dash" label={`Less: ${label}`} onPress={() => step(-1)} disabled={n !== null && n <= range.min} />
        <Field
          label={`${title ?? label}${full ? `, in ${full}` : ''}`}
          hideLabel
          suffix={unit === '%' ? '%' : unit === 'trading days' ? 'days' : unit}
          nativeID={`tile${id}`}
          value={value}
          onChangeText={onChange}
          keyboardType={range.decimals ? 'decimal-pad' : 'number-pad'}
          inputMode={range.decimals ? 'decimal' : 'numeric'}
          placeholder={offLabel ?? 'Your own'}
          maxLength={6}
          style={styles.grow}
        />
        <Step icon="plus" label={`More: ${label}`} onPress={() => step(1)} disabled={n !== null && n >= range.max} />
      </View>
      <View style={styles.picks}>
        <Choice<number | null> options={picks} value={off ? null : (n ?? undefined)} onChange={(o) => onChange(o === null ? '' : String(o))} format={name} />
      </View>
      <Text style={[text.readout, styles.hint, bad && styles.badText]} accessibilityLiveRegion="polite" aria-live="polite">
        {bad ? numberProblem(value, range, unit) : hint}
      </Text>
    </SheetTile>
  );
}

function Step({ icon, label, onPress, disabled }: { icon: 'dash' | 'plus'; label: string; onPress: () => void; disabled: boolean }) {
  return (
    <Tap onPress={onPress} disabled={disabled} haptic="select" accessibilityRole="button" accessibilityLabel={label} style={[styles.step, disabled && styles.stepOff]}>
      <Icon name={icon} color={color.ink} size={22} />
    </Tap>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  name: { marginBottom: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: '30%',
    minHeight: 68,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.cardBorder,
    backgroundColor: color.surface,
    justifyContent: 'center',
  },
  wide: { flexBasis: '60%' },
  full: { flexBasis: '100%', paddingRight: 40 },
  chevron: { position: 'absolute', right: 12, top: 0, bottom: 0, justifyContent: 'center' },
  label: { letterSpacing: 0.2 },
  bad: { borderColor: color.loss },
  badText: { color: color.loss },
  help: { marginBottom: 16 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  picks: { marginTop: 16 },
  grow: { flex: 1 },
  step: { width: 56, height: 56, borderRadius: radius.md, backgroundColor: color.sunk, alignItems: 'center', justifyContent: 'center' },
  stepOff: { opacity: 0.45 },
  hint: { marginTop: 12 },
});
