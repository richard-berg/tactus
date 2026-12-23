import { expect, test } from 'vitest';
import { openvexFromGrype } from './grype-vex.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const PRODUCT = 'https://github.com/richard-berg/tactus/releases/tag/v1.0.0';
const TIMESTAMP = '2026-12-23T12:00:00Z';

test('converts ignored deb wont-fix matches into sorted OpenVEX statements', () => {
  const report = {
    descriptor: { timestamp: TIMESTAMP },
    ignoredMatches: [
      {
        vulnerability: { id: 'CVE-2026-0002' },
        artifact: {
          type: 'deb',
          purl: 'pkg:deb/debian/libstdc++6@14.2.0-19',
        },
        appliedIgnoreRules: [
          { 'fix-state': 'wont-fix', package: { type: 'deb' } },
        ],
      },
      {
        vulnerability: { id: 'CVE-2026-0002' },
        artifact: {
          type: 'deb',
          purl: 'pkg:deb/debian/gcc-14-base@14.2.0-19',
        },
        appliedIgnoreRules: [
          { 'fix-state': 'wont-fix', package: { type: 'deb' } },
        ],
      },
      {
        // Duplicate package for same CVE is deduplicated.
        vulnerability: { id: 'CVE-2026-0002' },
        artifact: {
          type: 'deb',
          purl: 'pkg:deb/debian/gcc-14-base@14.2.0-19',
        },
        appliedIgnoreRules: [
          { 'fix-state': 'wont-fix', package: { type: 'deb' } },
        ],
      },
      {
        vulnerability: { id: 'CVE-2026-0001' },
        artifact: { type: 'deb', purl: 'pkg:deb/debian/libc6@2.41-12' },
        appliedIgnoreRules: [
          { 'fix-state': 'wont-fix', package: { type: 'deb' } },
        ],
      },
      {
        // Non-deb match must be excluded even if a rule says wont-fix.
        vulnerability: { id: 'GHSA-0000-0000-0000' },
        artifact: { type: 'npm', purl: 'pkg:npm/example@1.0.0' },
        appliedIgnoreRules: [
          { 'fix-state': 'wont-fix', package: { type: 'deb' } },
        ],
      },
      {
        // Per-CVE deb exception is not the deb wont-fix policy rule.
        vulnerability: { id: 'CVE-2026-0003' },
        artifact: { type: 'deb', purl: 'pkg:deb/debian/other@1.0.0' },
        appliedIgnoreRules: [
          {
            vulnerability: 'CVE-2026-0003',
            package: { name: 'other', type: 'deb' },
          },
        ],
      },
    ],
  };

  expect(
    openvexFromGrype(report, { product: PRODUCT, digest: DIGEST }),
  ).toEqual({
    '@context': 'https://openvex.dev/ns/v0.2.0',
    '@id': `${PRODUCT}#openvex`,
    author: 'Tactus',
    role: 'Document Creator',
    timestamp: TIMESTAMP,
    version: 1,
    statements: [
      {
        vulnerability: { name: 'CVE-2026-0001' },
        products: [
          {
            '@id': PRODUCT,
            hashes: { 'sha-256': 'a'.repeat(64) },
            subcomponents: [{ '@id': 'pkg:deb/debian/libc6@2.41-12' }],
          },
        ],
        status: 'affected',
        action_statement:
          "No fix is available: Debian marks this package's vulnerability as wont-fix.",
        status_notes:
          '.grype.yaml ignores wont-fix findings for deb packages only; npm findings still fail the gate.',
      },
      {
        vulnerability: { name: 'CVE-2026-0002' },
        products: [
          {
            '@id': PRODUCT,
            hashes: { 'sha-256': 'a'.repeat(64) },
            subcomponents: [
              { '@id': 'pkg:deb/debian/gcc-14-base@14.2.0-19' },
              { '@id': 'pkg:deb/debian/libstdc++6@14.2.0-19' },
            ],
          },
        ],
        status: 'affected',
        action_statement:
          "No fix is available: Debian marks this package's vulnerability as wont-fix.",
        status_notes:
          '.grype.yaml ignores wont-fix findings for deb packages only; npm findings still fail the gate.',
      },
    ],
  });
});

test('emits an empty statements array when no deb wont-fix matches were ignored', () => {
  expect(
    openvexFromGrype(
      { descriptor: { timestamp: TIMESTAMP }, ignoredMatches: [] },
      { product: PRODUCT, digest: DIGEST },
    ).statements,
  ).toEqual([]);
});

test('rejects invalid inputs', () => {
  expect(() =>
    openvexFromGrype(null, { product: PRODUCT, digest: DIGEST }),
  ).toThrow();
  expect(() =>
    openvexFromGrype({}, { product: PRODUCT, digest: DIGEST }),
  ).toThrow();
  expect(() =>
    openvexFromGrype(
      { descriptor: { timestamp: TIMESTAMP } },
      { product: 'not-a-url', digest: DIGEST },
    ),
  ).toThrow();
  expect(() =>
    openvexFromGrype(
      { descriptor: { timestamp: TIMESTAMP } },
      { product: PRODUCT, digest: 'sha256:short' },
    ),
  ).toThrow();
  expect(() =>
    openvexFromGrype(
      {
        descriptor: { timestamp: TIMESTAMP },
        ignoredMatches: [
          {
            vulnerability: {},
            artifact: { type: 'deb', purl: 'pkg:deb/debian/libc6@2.41-12' },
            appliedIgnoreRules: [
              { 'fix-state': 'wont-fix', package: { type: 'deb' } },
            ],
          },
        ],
      },
      { product: PRODUCT, digest: DIGEST },
    ),
  ).toThrow();
  expect(() =>
    openvexFromGrype(
      {
        descriptor: { timestamp: TIMESTAMP },
        ignoredMatches: [
          {
            vulnerability: { id: 'CVE-2026-0001' },
            artifact: { type: 'deb' },
            appliedIgnoreRules: [
              { 'fix-state': 'wont-fix', package: { type: 'deb' } },
            ],
          },
        ],
      },
      { product: PRODUCT, digest: DIGEST },
    ),
  ).toThrow();
});
