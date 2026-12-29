// ADR-019, ADR-021. Catch forbidden declarations before a provider is involved.
// This source check complements reviewed plans and golden IAM tests. It does not
// evaluate HCL expressions or prove effective permissions.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { expect, test } from 'vitest';

const publicAccessPaths = new Set<string>(); // #123 and #46 add reviewed paths.
const bootstrap = new Set(['bootstrap-staging', 'bootstrap-production']);

// Avoid joining tokens across comments. Keep strings intact (including URLs).
function source(hcl: string) {
  // A heredoc can contain comment delimiters and backend-shaped text. Until
  // the policy can parse it, fail closed before attempting to strip comments.
  if (/<<-?\S+[ \t]*\r?$/m.test(hcl)) {
    throw new Error('Heredocs require an HCL-aware policy scanner.');
  }
  // A quote inside a template expression starts a nested string. Track
  // the depth at which to resume each enclosing string on its closing brace.
  let quoted = false;
  let braces = 0;
  const templates: number[] = [];
  let code = '';
  for (let i = 0; i < hcl.length; i++) {
    const c = hcl.charAt(i);
    if (quoted) {
      if (c === '\\') {
        code += c + hcl.charAt(++i);
        continue;
      }
      if (hcl.startsWith('$${', i) || hcl.startsWith('%%{', i)) {
        code += hcl.slice(i, i + 3);
        i += 2;
        continue;
      }
      if ((c === '$' || c === '%') && hcl[i + 1] === '{') {
        templates.push(braces);
        braces++;
        quoted = false;
        code += c + '{';
        i++;
        continue;
      }
    } else {
      if (c === '#' || hcl.startsWith('//', i)) {
        const end = hcl.indexOf('\n', i);
        if (end === -1) break;
        i = end;
        code += '\n';
        continue;
      }
      if (hcl.startsWith('/*', i)) {
        const end = hcl.indexOf('*/', i + 2);
        if (end === -1) throw new Error('Unterminated block comment.');
        i = end + 1;
        code += ' ';
        continue;
      }
      if (c === '{') braces++;
      if (c === '}') {
        braces--;
        if (templates.at(-1) === braces) {
          templates.pop();
          quoted = true;
        }
      }
    }
    if (c === '"') quoted = !quoted;
    code += c;
  }
  return code;
}

// Deny dynamic project roles unless the entire binding is a reviewed
// bootstrap loop. Its two role lists are pinned by both bootstrap plans.
// #47 still needs its own declaration review and updated golden plans.
const importReader = `resource "google_project_iam_member" "import_reader" {
project = var.project_id
role = "roles/secretmanager.secretAccessor"
member = "serviceAccount:\${local.emails.worker}"
condition {
title = "import-credentials"
expression = "resource.name.startsWith(\\"projects/\${data.google_project.env.number}/secrets/tactus-import-\\")"
}
}`;

function unsafeProjectRole(path: string, text: string) {
  // Normalize layout outside strings, preserving the exact CEL expression.
  let remaining = text
    .replace(/^[ \t]+/gm, '')
    .replace(/^([\w-]+)[ \t]+=[ \t]+/gm, '$1 = ')
    .replace(/\n+/g, '\n');
  if (path === 'infra/modules/gcp-bootstrap/main.tf') {
    for (const [name, account, role] of [
      ['apply', 'tactus-tofu', 'admin'],
      ['plan', 'tactus-tofu-plan', 'viewer'],
    ] as const) {
      const roles =
        remaining.split(name + '_roles = toset([')[1]?.split('])')[0] ?? '';
      if (
        roles.match(/roles\/secretmanager\.[\w.]+/g)?.join() !==
        'roles/secretmanager.' + role
      )
        return true;
      remaining = remaining.replace(
        `resource "google_project_iam_member" "${name}" {
for_each = local.${name}_roles
project = var.project_id
role = each.key
member = "serviceAccount:\${local.emails["${account}"]}"
}`,
        '',
      );
    }
  }
  if (path === 'infra/modules/gcp-env/main.tf') {
    remaining = remaining.replace(importReader, '');
  }
  // Only simple literal non-secret roles can be proved safe here. Reject
  // additional templates, nested blocks or computed roles for review.
  remaining = remaining.replace(
    /\bresource\s+"google_project_iam_member"\s+"[\w-]+"\s*\{([^{}]*)\}/g,
    (block: string, body: string) =>
      /^role = "roles\/(?!secretmanager\.)[\w.]+"[ \t]*$/m.test(body)
        ? ''
        : block,
  );
  return /\bgoogle_project_iam_member\b(?!\.)/.test(remaining);
}

const forbidden = [
  [
    'secret version',
    /\bgoogle_secret_manager_(?:regional_)?secret_version(?:_access)?\b/,
  ],
  ['credential value', /\brandom_password\b|\bsecret_data(?:_wo)?\s*=(?!=)/],
  ['service account key', /\bgoogle_service_account_key\b/],
  ['authoritative IAM', /\bgoogle_\w+_iam_(?:binding|policy|audit_config)\b/],
  ['basic role', /\broles\/(?:owner|editor|viewer)\b/],
  ['Cloudflare token resource', /\bcloudflare_(?:api|account)_token\b/],
  // These arguments must not occur in providers. Keeping them out of other
  // blocks, too, prevents them being passed into a module under the same name.
  [
    'credential argument',
    /\b(?:credentials|access_token|api_key|api_token)\s*=(?!=)/,
  ],
  [
    'Cloud SQL',
    /\bgoogle_sql_\w+|sqladmin\.googleapis\.com|\b(?:roles\/)?cloudsql\./i,
  ],
  [
    'Neon management secret',
    /\bneon_(?:[a-z0-9]+_)*(?:owner_url|management_token|api_key)\b/i,
  ],
] as const;

function violations(path: string, hcl: string) {
  const text = source(hcl).replace(
    /\\(?:u([a-f0-9A-F]{4})|U([a-f0-9A-F]{8}))/g,
    (_token: string, short: string | undefined, long: string) =>
      String.fromCodePoint(Number.parseInt(short ?? long, 16)),
  );
  const findings: string[] = [];
  for (const [rule, pattern] of forbidden) {
    if (pattern.test(text)) findings.push(rule);
  }
  if (
    !publicAccessPaths.has(path) &&
    /\b(?:allUsers|allAuthenticatedUsers)\b/.test(text)
  ) {
    findings.push('public principal');
  }
  if (unsafeProjectRole(path, text))
    findings.push('project Secret Manager access or unreviewed project role');
  return findings;
}

function backendBlocks(file: string) {
  return [
    ...source(file).matchAll(
      /(?:^|[\n{])\s*backend\b\s*("[^"]*"|[\w-]+)\s*\{([^{}]*)/g,
    ),
  ];
}

function validBackend(root: string, files: string[]) {
  const declarations = files.flatMap(backendBlocks);
  if (bootstrap.has(root)) return declarations.length === 0;
  const [backend] = declarations;
  return (
    declarations.length === 1 &&
    backend?.[1] === '"gcs"' &&
    /\bbucket\s*=\s*"[a-z0-9._-]+-tfstate"/.test(backend[2] ?? '')
  );
}

function readSource(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!fstatSync(fd).isFile())
      throw new Error('Expected a regular infrastructure file.');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function activeSource(name: string) {
  // OpenTofu ignores hidden and editor-backup files when loading a directory.
  return name.endsWith('.tf') && !name.startsWith('.') && !name.startsWith('#');
}

function scan(dir: string, roots: Map<string, string[]>) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = dir + '/' + entry.name;
    expect(entry.isSymbolicLink(), path).toBe(false);
    if (entry.isDirectory()) {
      if (entry.name === '.terraform') continue; // Local provider installations.
      if (dir === 'infra/roots') roots.set(entry.name, []);
      scan(path, roots);
      continue;
    }
    // Alternative source formats would escape the HCL policy scanner.
    expect(path).not.toMatch(/\.(?:tf\.json|tofu(?:\.json)?)$/);
    if (!path.endsWith('.tf')) continue;
    const file = readSource(path);
    expect(violations(path, file), path).toEqual([]);
    const root = /^infra\/roots\/([^/]+)\/[^/]+\.tf$/.exec(path)?.[1];
    if (root && activeSource(entry.name)) roots.get(root)?.push(file);
    else expect(backendBlocks(file), path).toHaveLength(0);
  }
}

test('every infrastructure source follows the access and state policy', () => {
  const roots = new Map<string, string[]>();
  scan('infra', roots);
  for (const [root, files] of roots) {
    expect(validBackend(root, files), root).toBe(true);
  }
});

function fixture(name: string) {
  return readFileSync('scripts/fixtures/infra-policy/' + name + '.tf', 'utf8');
}

test('each forbidden declaration trips its own control', () => {
  const covered = new Set<string>();
  for (const line of fixture('forbidden').trim().split(/\r?\n/)) {
    const [declaration, rule] = line.split(' # ');
    if (!rule || !declaration) throw new Error('Invalid policy fixture.');
    covered.add(rule);
    expect(violations('infra/example.tf', declaration), declaration).toEqual([
      rule,
    ]);
  }
  expect(covered).toEqual(
    new Set([...forbidden.map(([rule]) => rule), 'public principal']),
  );
});

test('comments, URLs and narrowly scoped access are permitted', () => {
  expect(violations('infra/example.tf', fixture('allowed'))).toEqual([]);
});

test('only bootstrap starts locally and every other root needs one GCS state bucket', () => {
  const good = fixture('gcs');
  for (const root of ['staging', 'production', 'cloudflare', 'future']) {
    expect(validBackend(root, [good])).toBe(true);
    expect(validBackend(root, [fixture('allowed')])).toBe(false);
    expect(validBackend(root, [fixture('wrong-bucket')])).toBe(false);
    expect(validBackend(root, [fixture('local')])).toBe(false);
    expect(validBackend(root, [fixture('compact')])).toBe(false);
    expect(validBackend(root, [good, good])).toBe(false);
  }
  for (const root of ['bootstrap-staging', 'bootstrap-production']) {
    expect(validBackend(root, [fixture('allowed')])).toBe(true);
    expect(validBackend(root, [good])).toBe(false);
    expect(validBackend(root, [fixture('compact')])).toBe(false);
  }
});

test('heredocs cannot mask forbidden declarations or supply a backend', () => {
  const file = fixture('heredoc');
  expect(() => violations('infra/example.tf', file)).toThrow('Heredocs');
  expect(() => validBackend('production', [file])).toThrow('Heredocs');
});

test('ignored files cannot satisfy the deployment backend requirement', () => {
  for (const ignored of ['.backend.tf', '#backend.tf', 'backend.tf~']) {
    const files = new Map([
      ['main.tf', 'terraform {}'],
      [ignored, fixture('gcs')],
    ]);
    const loaded = [...files]
      .filter(([name]) => activeSource(name))
      .map(([, file]) => file);
    expect(validBackend('production', loaded)).toBe(false);
  }
});

test('nested template strings cannot hide resources or turn comments into state backends', () => {
  const file = fixture('template');
  expect(violations('infra/example.tf', file)).toEqual(['service account key']);
  expect(validBackend('production', [file])).toBe(false);
});

test('the module guard distinguishes declarations from names and descriptions', () => {
  expect(backendBlocks('variable "backend" { type = string }')).toHaveLength(0);
  expect(
    backendBlocks('description = "GCS bucket for backend migration."'),
  ).toHaveLength(0);
  for (const name of ['gcs', 'local', 'compact', 'wrong-bucket']) {
    expect(backendBlocks(fixture(name)), name).toHaveLength(1);
  }
});

test('project Secret Manager access is limited to the reviewed bootstrap accounts and exact worker import prefix', () => {
  const path = 'infra/modules/gcp-env/main.tf';
  const approved = fixture('import-reader');
  const rule = 'project Secret Manager access or unreviewed project role';
  expect(violations(path, approved)).toEqual([]);
  expect(violations('infra/example.tf', approved)).toEqual([rule]);
  for (const candidate of [
    approved.replace('worker', 'api'),
    approved.replace('secretAccessor', 'admin'),
    approved.replace('secretAccessor', 'viewer'),
    approved.replace('tactus-import-', 'tactus-'),
    approved.replace('tactus-import-', 'tactus-import'),
    approved.replace('data.google_project.env.number', 'var.other_number'),
    approved.replace('startsWith', 'contains'),
    approved.replace('condition {', 'dynamic "condition" {'),
    approved.replace(/condition \{[\s\S]+/, '}'),
    approved.replace(
      'roles/secretmanager.secretAccessor',
      'roles/secretmanager.unknown',
    ),
    approved + approved,
    'resource "google_project_iam_member" "access" { role = local.role }',
    'resource "google_project_iam_member" "access" { role = "roles/secretmanager.secretAccessor" }',
  ]) {
    expect(violations(path, candidate)).toEqual([rule]);
  }
});

test('bootstrap cannot add a project secret role or transfer its metadata access to the API', () => {
  const path = 'infra/modules/gcp-bootstrap/main.tf';
  const bootstrapFile = readSource(path);
  for (const candidate of [
    bootstrapFile.replace(
      'roles/secretmanager.viewer',
      'roles/secretmanager.secretAccessor',
    ),
    bootstrapFile.replace(
      'roles/secretmanager.admin',
      'roles/secretmanager.admin", "roles/secretmanager.viewer',
    ),
    bootstrapFile.replace(
      'local.emails["tactus-tofu-plan"]',
      'local.emails["tactus-api"]',
    ),
    bootstrapFile.replace(
      'local.emails["tactus-tofu"]',
      'local.emails["tactus-worker"]',
    ),
  ]) {
    expect(unsafeProjectRole(path, source(candidate))).toBe(true);
  }
});

// Deployment roots retain a second locked dependency and are only validated
// by infra:check. Pin the inputs connecting them to the mock-tested plans.
test.each(['staging', 'production'])(
  '%s uses its matching inventory and WIF environment',
  (env) => {
    const root = source(readSource('infra/roots/' + env + '/main.tf')).replace(
      /\s+/g,
      ' ',
    );
    expect(root).toContain(
      'locals { project = jsondecode(file("${path.root}/../../environments.json")).' +
        env +
        ' }',
    );
    expect(root).toContain(
      'module "env" { source = "../../modules/gcp-env" env = "' +
        env +
        '" project_id = local.project.projectId region = local.project.region }',
    );
  },
);
