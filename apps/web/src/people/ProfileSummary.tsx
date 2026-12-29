import { FormattedMessage, useIntl } from 'react-intl';
import type { Person, Section } from './queries.ts';
import { people } from './messages.ts';

export function Avatar({ name }: { name: string }) {
  const { locale } = useIntl();
  const words = name.trim().split(/\s+/u);
  const initials = [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => word && Array.from(word)[0])
    .join('')
    .toLocaleUpperCase(locale);
  return (
    <span
      aria-hidden="true"
      data-i18n-exempt
      className="grid size-20 shrink-0 place-items-center rounded-full bg-accent/10 text-xl font-semibold tracking-tight text-accent"
    >
      {initials}
    </span>
  );
}

export function Chip({ section }: { section: Section }) {
  const color =
    section.color && /^#[0-9a-f]{6}$/.test(section.color)
      ? section.color
      : 'currentColor';
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-line/20 bg-bg px-3 py-1 text-sm">
      <svg className="size-3 shrink-0" viewBox="0 0 12 12" aria-hidden="true">
        <circle cx="6" cy="6" r="6" fill={color} />
      </svg>
      <bdi data-i18n-exempt>{section.name}</bdi>
    </span>
  );
}

export function Summary({ person }: { person: Person }) {
  return (
    <>
      {person.pronouns && (
        <bdi className="block text-sm text-muted" data-i18n-exempt>
          {person.pronouns}
        </bdi>
      )}
      <span className="mt-3 flex flex-wrap justify-center gap-2">
        {person.sections.length ? (
          person.sections.map((section) => (
            <Chip key={section.sectionId} section={section} />
          ))
        ) : (
          <span className="text-sm text-muted">
            <FormattedMessage {...people.noSection} />
          </span>
        )}
      </span>
    </>
  );
}
