import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  title: {
    id: 'reports.rule.title',
    defaultMessage: 'Try an advanced rule',
    description: 'Disclosure for a temporary attendance simulation.',
  },
  hint: {
    id: 'reports.rule.hint',
    defaultMessage:
      'Compare one rule with a step in the policy that applies to this event. This preview is temporary. Saving the policy leaves the rule out.',
    description: 'Disclosure for a temporary attendance simulation.',
  },
  step: {
    id: 'reports.rule.step',
    defaultMessage: 'Compare with step',
    description: 'A numbered step in the effective escalation ladder.',
  },
  group: {
    id: 'reports.rule.group',
    defaultMessage: 'Rule {path}',
    description: 'The path identifies a nested rule, for example 1.2.',
  },
  measure: {
    id: 'reports.rule.measure',
    defaultMessage: 'Condition',
    description: 'Measure in a read-only attendance comparison.',
  },
  absencePoints: {
    id: 'reports.rule.absence-points',
    defaultMessage: 'Absence points',
    description: 'Measure in a read-only attendance comparison.',
  },
  rate: {
    id: 'reports.rule.rate',
    defaultMessage: 'Attendance percentage',
    description: 'Measure in a read-only attendance comparison.',
  },
  absences: {
    id: 'reports.rule.absences',
    defaultMessage: 'Absence count',
    description: 'Measure in a read-only attendance comparison.',
  },
  consecutiveAbsences: {
    id: 'reports.rule.consecutive-absences',
    defaultMessage: 'Consecutive absences',
    description: 'Measure in a read-only attendance comparison.',
  },
  and: {
    id: 'reports.rule.and',
    defaultMessage: 'All of these (AND)',
    description: 'Boolean operator in a group of attendance rules.',
  },
  or: {
    id: 'reports.rule.or',
    defaultMessage: 'Any of these (OR)',
    description: 'Boolean operator in a group of attendance rules.',
  },
  not: {
    id: 'reports.rule.not',
    defaultMessage: 'Opposite of this (NOT)',
    description: 'Boolean operator in a group of attendance rules.',
  },
  comparison: {
    id: 'reports.rule.comparison',
    defaultMessage: 'Comparison',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  lt: {
    id: 'reports.rule.lt',
    defaultMessage: 'Less than',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  lte: {
    id: 'reports.rule.lte',
    defaultMessage: 'At most',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  eq: {
    id: 'reports.rule.eq',
    defaultMessage: 'Exactly',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  gte: {
    id: 'reports.rule.gte',
    defaultMessage: 'At least',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  gt: {
    id: 'reports.rule.gt',
    defaultMessage: 'More than',
    description: 'Comparison with the threshold entered by the administrator.',
  },
  value: {
    id: 'reports.rule.value',
    defaultMessage: 'Value',
    description: 'Input to an attendance comparison.',
  },
  percent: {
    id: 'reports.rule.percent',
    defaultMessage: 'Percentage (0–100)',
    description: 'Input to an attendance comparison.',
  },
  category: {
    id: 'reports.rule.category',
    defaultMessage: 'Absence category',
    description: 'Filter for counting absences by notice or event.',
  },
  any: {
    id: 'reports.rule.any',
    defaultMessage: 'All absences',
    description: 'Filter for counting absences by notice or event.',
  },
  marked: {
    id: 'reports.rule.marked',
    defaultMessage: 'With notice',
    description: 'Filter for counting absences by notice or event.',
  },
  awol: {
    id: 'reports.rule.awol',
    defaultMessage: 'Without notice',
    description: 'Filter for counting absences by notice or event.',
  },
  unmarked: {
    id: 'reports.rule.unmarked',
    defaultMessage: 'No attendance mark',
    description: 'Filter for counting absences by notice or event.',
  },
  mandatory: {
    id: 'reports.rule.mandatory',
    defaultMessage: 'Mandatory events only',
    description: 'Filter for counting absences by notice or event.',
  },
  weighted: {
    id: 'reports.rule.weighted',
    defaultMessage: 'Use event weights',
    description: 'Input to an attendance comparison.',
  },
  run: {
    id: 'reports.rule.run',
    defaultMessage: 'Streak',
    description: 'Consecutive absence streak counted up to the selected event.',
  },
  current: {
    id: 'reports.rule.current',
    defaultMessage: 'Current',
    description: 'Consecutive absence streak counted up to the selected event.',
  },
  longest: {
    id: 'reports.rule.longest',
    defaultMessage: 'Longest',
    description: 'Consecutive absence streak counted up to the selected event.',
  },
  add: {
    id: 'reports.rule.add',
    defaultMessage: 'Add condition',
    description: 'Control or feedback for the attendance rule editor.',
  },
  remove: {
    id: 'reports.rule.remove',
    defaultMessage: 'Remove condition {path}',
    description: 'The path identifies a nested rule, for example 1.2.',
  },
  invalid: {
    id: 'reports.rule.invalid',
    defaultMessage:
      'Check the rule values. Counts must be whole numbers. Enter percentages from 0 to 100 with up to three decimal places.',
    description: 'Control or feedback for the attendance rule editor.',
  },
  preview: {
    id: 'reports.rule.preview',
    defaultMessage: 'Test rule',
    description: 'Control or feedback for the attendance rule editor.',
  },
  totals: {
    id: 'reports.rule.totals',
    defaultMessage:
      '{matched, number} match · {entered, number} entering · {exited, number} leaving',
    description:
      'Who reaches this step under the proposed and effective rules.',
  },
  enter: {
    id: 'reports.rule.enter',
    defaultMessage: 'Entering',
    description:
      'Who reaches this step under the proposed and effective rules.',
  },
  exit: {
    id: 'reports.rule.exit',
    defaultMessage: 'Leaving',
    description:
      'Who reaches this step under the proposed and effective rules.',
  },
  stay: {
    id: 'reports.rule.stay',
    defaultMessage: 'Still matches',
    description:
      'Who reaches this step under the proposed and effective rules.',
  },
  yes: {
    id: 'reports.rule.yes',
    defaultMessage: 'Met',
    description: 'Evidence for a single comparison, before Boolean operators.',
  },
  no: {
    id: 'reports.rule.no',
    defaultMessage: 'Not met',
    description: 'Evidence for a single comparison, before Boolean operators.',
  },
  fact: {
    id: 'reports.rule.fact',
    defaultMessage: 'Comparison {index, number} · {result} · {value}',
    description: 'Evidence for a single comparison, before Boolean operators.',
  },
  empty: {
    id: 'reports.rule.empty',
    defaultMessage: 'No attendance credit to compare',
    description: 'Evidence for a single comparison, before Boolean operators.',
  },
  facts: {
    id: 'reports.rule.facts',
    defaultMessage:
      'Comparisons are shown in rule order, before any NOT is applied.',
    description: 'Evidence for a single comparison, before Boolean operators.',
  },
});

export const rule: Record<keyof typeof messages, MessageDescriptor> = messages;
