import { describe, expect, test } from 'vitest';
import {
  AUDITION_CATEGORIES,
  CreateAuditionInput,
  CreateAuditionStageDefInput,
  UpdateAuditionInput,
} from './auditions.ts';

const ID = '01920000-0000-7000-8000-000000002001';

describe('the audition inputs', () => {
  test('the categories are the domain model list, in order', () => {
    expect(AUDITION_CATEGORIES).toEqual([
      'inquiry',
      'scheduled',
      'auditioned',
      'accepted',
      'waitlisted',
      'declined',
      'withdrawn',
    ]);
  });

  test('a stage needs a name and a known category', () => {
    expect(
      CreateAuditionStageDefInput.parse({
        name: ' Waitlist ',
        category: 'waitlisted',
      }),
    ).toEqual({ name: 'Waitlist', category: 'waitlisted' });
    expect(
      CreateAuditionStageDefInput.safeParse({ name: 'X', category: 'offered' })
        .success,
    ).toBe(false);
  });

  test('an audition takes optional instants and notes; an update needs a field and may clear one', () => {
    const base = {
      orgPersonId: ID,
      ensembleId: ID,
      seasonId: ID,
      auditionStageDefId: ID,
    };
    expect(CreateAuditionInput.safeParse(base).success).toBe(true);
    expect(
      CreateAuditionInput.safeParse({ ...base, scheduledAt: 'tomorrow' })
        .success,
    ).toBe(false);
    expect(UpdateAuditionInput.safeParse({ auditionId: ID }).success).toBe(
      false,
    );
    expect(
      UpdateAuditionInput.safeParse({ auditionId: ID, auditionNotes: null })
        .success,
    ).toBe(true);
  });

  test('a rejected note is never quoted', () => {
    const secret = `secret-${'x'.repeat(10_000)}`;
    const result = UpdateAuditionInput.safeParse({
      auditionId: ID,
      auditionNotes: secret,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('secret-');
  });
});
