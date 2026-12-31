import { useId } from 'react';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { inputClass } from '../Frame.tsx';
import { r } from './messages.ts';
import {
  inputPattern,
  labels,
  optionName,
  newRow,
  record,
  variants,
  type Field,
  type Value,
} from './fields.ts';

function Radios({
  label,
  value,
  options,
  change,
}: {
  label: MessageDescriptor;
  value: Value | undefined;
  options: string[];
  change: (value: string) => void;
}) {
  const id = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="text-muted">
        <FormattedMessage {...label} />
      </legend>
      <div className="flex flex-wrap gap-x-4">
        {options.map((option) => (
          <label
            key={option}
            className="flex min-h-(--tactus-min-target) cursor-pointer items-center gap-2"
          >
            <input
              type="radio"
              name={id}
              required
              checked={value === option}
              value={option}
              className="size-4 shrink-0 accent-accent"
              onChange={() => {
                change(option);
              }}
            />
            <FormattedMessage {...labels.get(option)} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface Props {
  field: Field;
  value: Value | undefined;
  change: (value: Value) => void;
  name?: string;
  required?: boolean;
  seasonNames?: string[] | undefined;
}

function Choice({ field, value, change, seasonNames }: Props) {
  const choices = variants(field);
  const data = record(value);
  const current = choices.find(
    (option) => optionName(option) === (data['action'] ?? 'assignSeason'),
  );
  return (
    <div className="space-y-2">
      <Radios
        label={r.action}
        value={current && optionName(current)}
        options={choices.map(optionName)}
        change={(selection) => {
          const next = choices.find(
            (choice) => optionName(choice) === selection,
          );
          if (next) change(newRow(next, data));
        }}
      />
      {current && (
        <Widgets
          field={current}
          value={data}
          change={change}
          seasonNames={seasonNames}
        />
      )}
    </div>
  );
}

function Repeated({
  field,
  row,
  value,
  change,
  name,
}: Props & { row: Field; name: string }) {
  const rows = Array.isArray(value) ? value : [];
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="font-semibold">
        <FormattedMessage {...labels.get(name)} />
      </legend>
      {rows.map((entry, index) => (
        <div key={index} className="space-y-2 rounded-md bg-surface p-3">
          <Widgets
            field={row}
            value={entry}
            change={(next) => {
              change(rows.with(index, next));
            }}
          />
          <Button
            variant="link"
            size="sm"
            disabled={rows.length <= (field.minItems ?? 0)}
            onClick={() => {
              change(rows.toSpliced(index, 1));
            }}
          >
            <FormattedMessage {...r.remove} />
          </Button>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          change([...rows, newRow(row)]);
        }}
      >
        <FormattedMessage {...r.add} />
      </Button>
    </fieldset>
  );
}

function Input({
  field,
  name,
  value,
  change,
  required,
  seasonNames,
}: Props & { name: string }) {
  const intl = useIntl();
  const label = labels.get(name) ?? r.unknown;
  if (field.enum)
    return (
      <Radios
        label={label}
        value={value}
        options={field.enum}
        change={change}
      />
    );
  if (field.type === 'boolean')
    return (
      <label className="flex min-h-(--tactus-min-target) items-center gap-2">
        <input
          type="checkbox"
          role="switch"
          className="size-5 shrink-0 accent-accent"
          checked={value === true}
          onChange={(event) => {
            change(event.target.checked);
          }}
        />
        <FormattedMessage {...label} />
      </label>
    );
  const text =
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  if (name === 'color')
    return (
      <fieldset className="min-w-0">
        <legend className="text-muted">
          <FormattedMessage {...label} />
        </legend>
        <div className="flex items-center gap-2">
          <input
            aria-label={intl.formatMessage(r.swatch)}
            type="color"
            className="size-(--tactus-min-target) shrink-0 cursor-pointer rounded-md"
            value={/^#[0-9a-fA-F]{6}$/u.test(text) ? text : '#000000'}
            onChange={(event) => {
              change(event.target.value);
            }}
          />
          <input
            className={inputClass}
            aria-label={intl.formatMessage(r.hex)}
            value={text}
            required={required}
            pattern={inputPattern(field.pattern)}
            onChange={(event) => {
              change(event.target.value.toLowerCase());
            }}
          />
        </div>
      </fieldset>
    );
  if (name === 'seasonName' && seasonNames)
    return (
      <label className="block text-muted">
        <FormattedMessage {...label} />
        <select
          value={text}
          required
          className={inputClass + ' text-fg'}
          onChange={(event) => {
            change(event.target.value);
          }}
        >
          <option value="" disabled>
            <FormattedMessage {...r.assignSeason} />
          </option>
          {seasonNames.map((season) => (
            <option key={season} value={season} data-i18n-exempt>
              {season}
            </option>
          ))}
        </select>
      </label>
    );
  const numeric = field.type === 'number' || field.type === 'integer';
  const decimal = field.anyOf?.find((option) => option.type === 'string');
  return (
    <label className="block text-muted">
      <FormattedMessage {...label} />
      <input
        className={inputClass + ' text-fg'}
        type={numeric ? 'number' : field.format === 'date' ? 'date' : 'text'}
        value={text}
        inputMode={decimal ? 'decimal' : undefined}
        step={field.type === 'number' ? 'any' : undefined}
        min={field.minimum}
        max={field.maximum}
        minLength={field.minLength}
        maxLength={field.maxLength}
        required={
          required && !field.anyOf?.some((option) => option.type === 'null')
        }
        pattern={inputPattern(decimal?.pattern ?? field.pattern)}
        onChange={(event) => {
          change(
            event.target.value === '' && decimal
              ? null
              : numeric && event.target.value !== ''
                ? event.target.valueAsNumber
                : event.target.value,
          );
        }}
      />
    </label>
  );
}

export function Widgets(props: Props) {
  const { field, value, change, name, seasonNames } = props;
  if (variants(field).length) {
    const choice = <Choice {...props} />;
    return name ? (
      <fieldset className="min-w-0">
        <legend className="font-semibold">
          <FormattedMessage {...labels.get(name)} />
        </legend>
        {choice}
      </fieldset>
    ) : (
      choice
    );
  }
  if (field.properties) {
    const data = record(value);
    const fields = (
      <div className="grid min-w-0 gap-x-4 gap-y-2 @md/card:grid-cols-2">
        {Object.entries(field.properties).map(([key, child]) => {
          if (key === 'action') return null;
          const required = field.required?.includes(key) ?? false;
          return (
            <div
              key={key}
              className={
                child.items || child.properties || child.enum
                  ? 'min-w-0 @md/card:col-span-2'
                  : 'min-w-0'
              }
            >
              <Widgets
                name={key}
                required={required}
                field={child}
                value={data[key]}
                seasonNames={seasonNames}
                change={(next) => {
                  const updated = { ...data, [key]: next };
                  if (!required && next === '')
                    Reflect.deleteProperty(updated, key);
                  change(updated);
                }}
              />
            </div>
          );
        })}
      </div>
    );
    return name ? (
      <fieldset className="min-w-0 space-y-2">
        <legend className="font-semibold">
          <FormattedMessage {...labels.get(name)} />
        </legend>
        {fields}
      </fieldset>
    ) : (
      fields
    );
  }
  if (!name) return null;
  if (field.items) return <Repeated {...props} row={field.items} name={name} />;
  return <Input {...props} name={name} />;
}
