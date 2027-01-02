import {
  AUDIENCE_LIMITS,
  COMPARISON_OPS,
} from '@tactus/domain/attendance-conditions';
import { MAX_ESCALATION_STEPS } from '@tactus/domain/attendance-policy-settings';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { useCan, useOrg } from '../org/index.ts';
import { formatNumber } from '../format/index.ts';
import { RequestError, inputStyle, quiet } from './Report.tsx';
import { conditionPreviewQuery, type PolicyInput } from './queries.ts';
import {
  type RuleInput,
  createDraft,
  nodeCount,
  parseDraft,
  type Draft,
} from './rule-draft.ts';
import { rule as m } from './rule-messages.ts';
import { policy } from './messages.ts';

type Scope = Pick<PolicyInput, 'scope' | 'windowDays'> & { ensembleId: string };
const measures = [
  'absencePoints',
  'rate',
  'absences',
  'consecutiveAbsences',
] as const;
const groups = ['and', 'or', 'not'] as const;

function optionLabel(key: keyof typeof m): MessageDescriptor {
  return m[key];
}

function Select<T extends keyof typeof m>({
  label,
  options,
  value,
  change,
}: {
  label: MessageDescriptor;
  options: readonly T[];
  value: T;
  change: (next: T) => void;
}) {
  const intl = useIntl();
  return (
    <label className="block min-w-0 text-sm font-medium">
      <FormattedMessage {...label} />
      <select
        className={inputStyle}
        value={value}
        onChange={(event) => {
          const selected = options.find((key) => key === event.target.value);
          if (selected) change(selected);
        }}
      >
        {options.map((key) => (
          <option key={key} value={key}>
            {intl.formatMessage(optionLabel(key))}
          </option>
        ))}
      </select>
    </label>
  );
}

function Editor({
  node,
  change,
  path,
  depth,
  available,
}: {
  node: Draft;
  change: (draft: Draft) => void;
  path: string;
  depth: number;
  available: number;
}) {
  const intl = useIntl();
  const canNest =
    depth < AUDIENCE_LIMITS.maxDepth && (available > 0 || 'of' in node);
  return (
    <fieldset className="grid min-w-0 gap-3 border-s-2 border-line ps-2 sm:ps-4">
      <legend className="mb-2 text-sm font-semibold text-accent">
        <FormattedMessage {...m.group} values={{ path }} />
      </legend>
      <Select
        label={m.measure}
        options={canNest ? [...measures, ...groups] : measures}
        value={node.kind}
        change={(kind) => {
          if (
            (kind === 'and' || kind === 'or') &&
            (node.kind === 'and' || node.kind === 'or')
          )
            change({ ...node, kind });
          else change(createDraft(kind));
        }}
      />
      {node.kind === 'not' ? (
        <Editor
          node={node.of}
          path={path + '.1'}
          depth={depth + 1}
          available={available}
          change={(of) => {
            change({ kind: 'not', of });
          }}
        />
      ) : 'of' in node ? (
        <>
          {node.of.map((child, index) => (
            <div className="grid min-w-0 gap-1" key={index}>
              <Editor
                node={child}
                path={path + '.' + String(index + 1)}
                depth={depth + 1}
                available={available}
                change={(next) => {
                  change({ ...node, of: node.of.with(index, next) });
                }}
              />
              {node.of.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="link"
                  className="justify-self-start"
                  onClick={() => {
                    change({
                      ...node,
                      of: node.of.filter((_, i) => i !== index),
                    });
                  }}
                >
                  <FormattedMessage
                    {...m.remove}
                    values={{ path: path + '.' + String(index + 1) }}
                  />
                </Button>
              )}
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            className="sm:justify-self-start"
            disabled={
              available === 0 || node.of.length === AUDIENCE_LIMITS.maxChildren
            }
            onClick={() => {
              change({
                ...node,
                of: [...node.of, createDraft('absencePoints')],
              });
            }}
          >
            <FormattedMessage {...m.add} />
          </Button>
        </>
      ) : (
        <>
          {node.kind === 'absences' && (
            <>
              <Select
                label={m.category}
                options={['any', 'marked', 'awol', 'unmarked'] as const}
                value={node.category}
                change={(category) => {
                  change({ ...node, category });
                }}
              />
              <label className="flex min-h-(--tactus-min-target) items-center gap-2">
                <input
                  type="checkbox"
                  checked={node.mandatoryOnly}
                  onChange={(event) => {
                    change({ ...node, mandatoryOnly: event.target.checked });
                  }}
                />
                <FormattedMessage {...m.mandatory} />
              </label>
            </>
          )}
          {node.kind === 'rate' && (
            <label className="flex min-h-(--tactus-min-target) items-center gap-2">
              <input
                type="checkbox"
                checked={node.weighted}
                onChange={(event) => {
                  change({ ...node, weighted: event.target.checked });
                }}
              />
              <FormattedMessage {...m.weighted} />
            </label>
          )}
          {node.kind === 'consecutiveAbsences' && (
            <Select
              label={m.run}
              options={['current', 'longest'] as const}
              value={node.run}
              change={(run) => {
                change({ ...node, run });
              }}
            />
          )}
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Select
              label={m.comparison}
              options={COMPARISON_OPS}
              value={node.op}
              change={(op) => {
                change({ ...node, op });
              }}
            />
            <label className="block min-w-0 text-sm font-medium">
              {intl.formatMessage(node.kind === 'rate' ? m.percent : m.value)}
              <input
                className={inputStyle}
                inputMode={
                  node.kind === 'rate' || node.kind === 'absencePoints'
                    ? 'decimal'
                    : 'numeric'
                }
                autoComplete="off"
                value={node.value}
                maxLength={16}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault();
                }}
                onChange={(event) => {
                  change({ ...node, value: event.target.value });
                }}
              />
            </label>
          </div>
        </>
      )}
    </fieldset>
  );
}

interface Context {
  eventId: string;
  scope: Scope;
}

function Result({
  eventId,
  scope,
  position,
  condition,
}: Context & { position: number; condition: RuleInput }) {
  const intl = useIntl();
  const [requested, request] = useState(false);
  const query = useQuery({
    ...conditionPreviewQuery(
      useApi(),
      useOrg().id,
      eventId,
      scope,
      position,
      condition,
    ),
    enabled: requested,
  });
  const people = useCan('people:read');
  const admin = useCan('admin:read');
  const data =
    requested && !query.error && !query.isFetching ? query.data : undefined;
  const number = (s: string) => formatNumber(s as `${number}`, intl);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="sm:justify-self-start"
        disabled={query.isFetching}
        onClick={() => {
          if (requested) void query.refetch();
          else request(true);
        }}
      >
        <FormattedMessage {...m.preview} />
      </Button>
      <div role="status" className="text-sm font-semibold">
        {query.isFetching && <FormattedMessage {...policy.comparing} />}
        {data && (
          <FormattedMessage
            {...m.totals}
            values={{
              matched: data.matched,
              entered: data.entered,
              exited: data.exited,
            }}
          />
        )}
      </div>
      {requested && query.error && <RequestError error={query.error} />}
      {data && admin && people && data.people.length > 0 && (
        <>
          <p className={quiet}>
            <FormattedMessage {...m.facts} />
          </p>
          <ul className="grid gap-2">
            {data.people.map((person) => (
              <li
                className="rounded-lg bg-bg p-3 wrap-anywhere"
                key={person.id}
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <bdi data-i18n-exempt className="font-medium">
                    {person.displayName}
                  </bdi>
                  <span className="font-medium text-accent">
                    {intl.formatMessage(
                      !person.matched
                        ? m.exit
                        : person.reached
                          ? m.stay
                          : m.enter,
                    )}
                  </span>
                </div>
                <ol className={quiet}>
                  {person.facts.map((fact, index) => (
                    <li key={index}>
                      <FormattedMessage
                        {...m.fact}
                        values={{
                          index: index + 1,
                          result: intl.formatMessage(
                            fact.matched ? m.yes : m.no,
                          ),
                          value:
                            fact.denominator === '0'
                              ? intl.formatMessage(m.empty)
                              : fact.denominator === '1'
                                ? number(fact.numerator)
                                : number(fact.numerator) +
                                  ' / ' +
                                  number(fact.denominator),
                        }}
                      />
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function RulePreview({ eventId, scope }: Context) {
  const [draft, change] = useState(() => createDraft('absencePoints'));
  const [position, choose] = useState(1);
  const condition = parseDraft(draft);
  return (
    <details className="min-w-0 border-t border-line/25 pt-2">
      <summary className="min-h-(--tactus-min-target) cursor-pointer py-3 font-medium text-accent">
        <FormattedMessage {...m.title} />
      </summary>
      <div className="grid min-w-0 gap-4">
        <p className={quiet}>
          <FormattedMessage {...m.hint} />
        </p>
        <label className="block min-w-0 text-sm font-medium">
          <FormattedMessage {...m.step} />
          <select
            className={inputStyle}
            value={position}
            onChange={(event) => {
              choose(Number(event.target.value));
            }}
          >
            {Array.from({ length: MAX_ESCALATION_STEPS }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <Editor
          node={draft}
          path="1"
          depth={1}
          available={AUDIENCE_LIMITS.maxNodes - nodeCount(draft)}
          change={change}
        />
        {condition ? (
          <Result
            key={JSON.stringify([position, condition])}
            eventId={eventId}
            scope={scope}
            position={position}
            condition={condition}
          />
        ) : (
          <p role="alert" className="text-danger">
            <FormattedMessage {...m.invalid} />
          </p>
        )}
      </div>
    </details>
  );
}
