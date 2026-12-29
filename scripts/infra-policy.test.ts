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
import { inventory } from './infra-inventory.ts';

// Remove at most one exact invocation grant in each reviewed file. The
// disconnected preview proposal also pins every grant together.
const runtimeIam = 'infra/modules/gcp-runtime/iam.tf';
const previewIam = 'infra/modules/preview/iam.tf';
const previewGrants = readSource(
  'scripts/fixtures/infra-policy/preview-iam.tf',
).trim();
const publicInvoker = `resource "google_cloud_run_v2_service_iam_member" "invoke_api" {
  project  = google_cloud_run_v2_service.api.project
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}`;
const publicInvokers = new Map([
  [runtimeIam, publicInvoker],
  [previewIam, publicInvoker.replaceAll('api', 'preview')],
]);
const bootstrap = new Set(['bootstrap-staging', 'bootstrap-production']);
const r2Module = 'infra/modules/r2/main.tf';

// This resource is authoritative for the service's audit settings. Pin the
// entire file so no second resource, dynamic block or exemption can ride along.
const auditPath = 'infra/modules/alerts/audit.tf';
const secretAudit = `resource "google_project_iam_audit_config" "secret_manager" {
  project = local.project.projectId
  service = "secretmanager.googleapis.com"

  audit_log_config {
    log_type = "DATA_READ"
  }

  audit_log_config {
    log_type = "ADMIN_READ"
  }
}`;

// Avoid joining tokens across comments. Keep strings intact (including URLs).
function source(hcl: string, blocks?: string[]) {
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
  // Also collect the direct fields of each declaration when requested.
  // Replace nested maps, conditions and template expressions with '?' so
  // their fields cannot mask a grant. Keep literal suffixes for matching.
  let fields = '';
  let start = 0;
  function openBrace() {
    if (blocks && braces === 1) fields += code.slice(start) + '?';
    braces++;
  }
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
        openBrace();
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
      if (c === '{') openBrace();
      if (c === '}') {
        braces--;
        if (blocks && braces === 0) {
          blocks.push(fields + code.slice(start));
          fields = '';
        }
        if (braces <= 1) start = code.length + 1;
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
  // Unconditional Secret Manager or Cloud Run roles need a separate review.
  // Reject additional templates, nested blocks and computed roles too.
  remaining = remaining.replace(
    /\bresource\s+"google_project_iam_member"\s+"[\w-]+"\s*\{([^{}]*)\}/g,
    (block: string, body: string) =>
      /^role = "roles\/(?!secretmanager\.|run\.)[\w.]+"[ \t]*$/m.test(body)
        ? ''
        : block,
  );
  return /\bgoogle_project_iam_member\b(?!\.)/.test(remaining);
}

// A mock plan sees the named resources, but omits lifecycle guards and
// would not notice another declaration exposing a bucket. Keep all R2
// resources in the disconnected proposal until rollout is reviewed.
function reviewedR2(path: string, text: string) {
  const declarations = [
    ...text.matchAll(/\bresource\s*"?(cloudflare_r2_\w+)"?\s*"?([\w-]+)"?/g),
  ].map((match) => match.slice(1).join('.'));
  if (path !== r2Module) return declarations.length === 0;
  const expected = [
    'cloudflare_r2_bucket.production',
    'cloudflare_r2_bucket.staging',
    'cloudflare_r2_bucket_lifecycle.multipart',
    'cloudflare_r2_managed_domain.private',
  ];
  const production =
    /^resource "cloudflare_r2_bucket" "production" \{[\s\S]*?^\}/m.exec(
      text,
    )?.[0] ?? '';
  const domain =
    /^resource "cloudflare_r2_managed_domain" "private" \{[\s\S]*?^\}/m.exec(
      text,
    )?.[0] ?? '';
  return (
    declarations.sort().join() === expected.join() &&
    /\blifecycle\s*\{\s*prevent_destroy\s*=\s*true\s*\}/.test(production) &&
    /^\s*enabled\s*=\s*false\s*$/m.test(domain)
  );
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
  [
    'invoker IAM bypass',
    /\binvoker_iam_disabled\s*=(?!=)|run\.googleapis\.com\/invoker-iam-disabled/,
  ],
  ['AWS access key', /\baws_iam_access_key\b/],
  ['AWS console login', /\baws_iam_user_login_profile\b/],
  ['AWS managed full access', /:iam::aws:policy\/[^"\s]*FullAccess\b/],
  ['wildcard action', /\bactions?"?\s*[:=]\s*(?:"\*"|\[[^\]]*"\*")/i],
  ['Cloudflare token resource', /\bcloudflare_(?:api|account)_token\b/],
  ['R2 deployment', /\bsource\s*=\s*"[^"]*\/r2(?:\/|")/],
  ['R2 object expiry', /\bdelete_objects_transition\b/],
  // These arguments must not occur in providers. Keeping them out of other
  // blocks, too, prevents them being passed into a module under the same name.
  [
    'credential argument',
    /\b(?:credentials|access_token|api_key|api_token|access_key|secret_key|token|profile|shared_credentials_files)\s*=(?!=)/,
  ],
  [
    'Cloud SQL',
    /\bgoogle_sql_\w+|cloud_?sql(?:_|\b)|sqladmin\.googleapis\.com/i,
  ],
  ['hosted database provisioning', /\b(?:resource|data)\s+"?neon_/i],
  ['literal database URL', /postgres(?:ql)?:\/\//i],
  [
    'Neon management secret',
    /\bneon_(?:[a-z0-9]+_)*(?:owner_url|management_token|api_key)\b/i,
  ],
] as const;

function decodeEscapes(text: string) {
  return text.replace(
    /\\(?:u([a-f0-9A-F]{4})|U([a-f0-9A-F]{8}))/g,
    (_token: string, short: string | undefined, long: string) =>
      String.fromCodePoint(Number.parseInt(short ?? long, 16)),
  );
}

// Authoritative bindings and policies are already forbidden everywhere.
// For additive grants, require either an unrelated bucket or a role that
// cannot be one of the three storage roles. Review unresolved pairs.
function unsafeDumpGrant(block: string) {
  const open = block.indexOf('{');
  if (
    !/^\s*resource\s*"?google_storage_bucket_iam_member\b/.test(
      decodeEscapes(block.slice(0, open)),
    )
  )
    return false;
  const body = block.slice(open + 1);
  const bucket = /^\s*bucket\s*=\s*"([a-z0-9_.?-]+)"[ \t]*$/m.exec(body)?.[1];
  if (bucket) {
    // An interpolation can supply part of the suffix, as in `${var.name}-dumps`.
    const last = bucket.lastIndexOf('?');
    const suffix = bucket.slice(last + 1);
    if (
      !suffix.endsWith('-db-dumps') &&
      (last < 0 || !'-db-dumps'.endsWith(suffix))
    )
      return false;
  }
  const role = /^\s*role\s*=\s*"(roles\/[\w.]+)"[ \t]*$/m.exec(body)?.[1];
  if (role)
    return /^roles\/storage\.(objectAdmin|admin|legacyBucketOwner)$/.test(role);
  // The bootstrap state grants use project-qualified custom role names.
  return !/^\s*role\s*=\s*"projects\/[\w?-]+\/roles\/[\w?-]+"[ \t]*$/m.test(
    body,
  );
}

// Calling either offline proposal would manage IAM. Require literal sources
// in intermediate modules too, even if a caller sets count to zero.
function unsafeModuleSource(block: string) {
  if (!/^\s*module\b/.test(block)) return false;
  const sources = [
    ...block.matchAll(/(?:^|\{)\s*source\s*=\s*(?:"([\w./-]+)"[ \t]*$)?/gm),
  ];
  const target = sources[0]?.[1];
  return (
    sources.length !== 1 ||
    !target ||
    /(?:^|\/)(?:alerts|preview)(?:\/|$)/i.test(target)
  );
}

function violations(path: string, hcl: string) {
  const blocks: string[] = [];
  const text = decodeEscapes(source(hcl, blocks));
  const findings: string[] = [];
  for (const [rule, pattern] of forbidden) {
    if (
      rule === 'authoritative IAM' &&
      path === auditPath &&
      hcl.trim() === secretAudit
    )
      continue;
    if (pattern.test(text)) findings.push(rule);
  }
  const invoker = publicInvokers.get(path);
  if (
    /\b(?:allUsers|allAuthenticatedUsers)\b/.test(
      invoker ? text.replace(invoker, '') : text,
    )
  ) {
    findings.push('public principal');
  }
  // Require a literal path inside each user declaration. Computed paths
  // and unfamiliar nested blocks need a separate review.
  const users = text.replace(
    /\bresource\s+"aws_iam_user"\s+"[\w-]+"\s*\{([^{}]*)\}/g,
    (block: string, body: string) =>
      /^\s*path\s*=\s*"\/tactus\/"\s*$/m.test(body) ? '' : block,
  );
  if (/\bresource\s+"?aws_iam_user\b/.test(users))
    findings.push('AWS user path');
  // No other project-level Run grant is allowed. Exact source comparison
  // also rejects computed principals or conditions hidden by mock inputs.
  if (path === previewIam && hcl.trim() !== previewGrants)
    findings.push('unreviewed preview IAM');
  if (
    unsafeProjectRole(
      path,
      path === previewIam ? text.replace(previewGrants, '') : text,
    )
  )
    findings.push('project Secret Manager access or unreviewed project role');
  if (blocks.some(unsafeDumpGrant)) findings.push('dump bucket administration');
  if (blocks.some(unsafeModuleSource))
    findings.push('alerts, preview or unresolved module source');
  if (!reviewedR2(path, text)) findings.push('unreviewed R2 resource');
  return findings;
}

function backendBlocks(file: string) {
  return [
    ...source(file).matchAll(
      /(?:^|[\n{])\s*backend\b\s*("[^"]*"|[\w-]+)\s*\{([^{}]*)([{}]|$)/g,
    ),
  ];
}

function backendPolicy(
  projects: Record<'staging' | 'production', { projectId: string }>,
) {
  return (root: string, files: string[]) => {
    const declarations = files.flatMap(backendBlocks);
    if (bootstrap.has(root)) return declarations.length === 0;
    const project = root === 'cloudflare' ? 'production' : root;
    if (project !== 'staging' && project !== 'production') return false;
    const [backend] = declarations;
    if (
      declarations.length !== 1 ||
      backend?.[1] !== '"gcs"' ||
      backend[3] !== '}'
    )
      return false;

    // The operator's first initialization uses these literals directly. Only
    // the two reviewed arguments are allowed, in either order, once each.
    const args = (backend[2] ?? '')
      .split('\n')
      .map((line) => line.trim().replace(/\s*=\s*/, '='))
      .filter(Boolean)
      .sort();
    const prefix = root === 'cloudflare' ? 'cloudflare' : 'env';
    return (
      args.length === 2 &&
      args[0] === 'bucket="' + projects[project].projectId + '-tfstate"' &&
      args[1] === 'prefix="' + prefix + '"'
    );
  };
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
  const parsed = inventory.safeParse(
    JSON.parse(readSource('infra/environments.json')),
  );
  if (!parsed.success)
    throw new Error('Expected valid infrastructure inventory.');
  const checkBackend = backendPolicy(parsed.data);
  for (const [root, files] of roots) {
    expect(checkBackend(root, files), root).toBe(true);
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
    new Set([
      ...forbidden.map(([rule]) => rule),
      'public principal',
      'AWS user path',
      'alerts, preview or unresolved module source',
      'unreviewed R2 resource',
    ]),
  );
});

test('comments, URLs and narrowly scoped access are permitted', () => {
  expect(violations('infra/example.tf', fixture('allowed'))).toEqual([]);
});

test('only the exact Secret Manager audit declaration in the alerts proposal is permitted', () => {
  const proposal = readSource(auditPath);
  const rule = ['authoritative IAM'];
  expect(proposal.trim()).toBe(secretAudit);
  expect(violations(auditPath, proposal)).toEqual([]);
  for (const path of [
    'infra/modules/alerts/override.tf',
    'infra/modules/gcp-env/main.tf',
    'infra/roots/staging/main.tf',
    'infra/roots/production/main.tf',
  ]) {
    expect(violations(path, proposal), path).toEqual(rule);
  }
  for (const shadow of [
    proposal,
    proposal.replace('"secret_manager"', '"other"'),
    'resource"google_project_iam_audit_config""extra"{}',
    'resource "google_project_iam_\\u0061udit_config" "extra" {}',
    'resource "google_organization_iam_audit_config" "org" {}',
    'resource "google_folder_iam_audit_config" "folder" {}',
    'resource "google_project_iam_binding" "extra" {}',
    'resource "google_project_iam_policy" "extra" {}',
  ]) {
    expect(violations(auditPath, proposal + shadow), shadow).toEqual(rule);
    expect(violations('infra/modules/alerts/main.tf', shadow), shadow).toEqual(
      rule,
    );
  }
});

test('audit settings reject other targets, log levels, exemptions and computed configuration', () => {
  const service = '"secretmanager.googleapis.com"';
  for (const candidate of [
    secretAudit.replace('"secret_manager"', '"other"'),
    secretAudit.replace('local.project.projectId', '"another-project"'),
    secretAudit.replace('local.project.projectId', 'var.project_id'),
    secretAudit.replace(service, '"allServices"'),
    secretAudit.replace(service, '"storage.googleapis.com"'),
    secretAudit.replace(service, 'var.service'),
    secretAudit.replace(
      /audit_log_config \{[\s\S]*$/,
      'dynamic "audit_log_config" {\n    for_each = var.logs\n    content { log_type = audit_log_config.value }\n  }\n}',
    ),
    secretAudit.replace(
      '  project',
      '  count = var.enabled ? 1 : 0\n  project',
    ),
    secretAudit.replace('  project', '  for_each = var.projects\n  project'),
    secretAudit.replace(
      /\n}$/,
      '\n  audit_log_config { log_type = "DATA_WRITE" }\n}',
    ),
    ...['DATA_READ', 'ADMIN_READ'].flatMap((level) => {
      const field = 'log_type = "' + level + '"';
      return [
        secretAudit.replace(field, 'log_type = "DATA_WRITE"'),
        secretAudit.replace(field, 'log_type = local.log_type'),
        secretAudit.replace(
          field,
          field + '\n    exempted_members = ["user:reader@example.invalid"]',
        ),
        secretAudit.replace(
          field,
          field + '\n    exempted_members = var.exemptions',
        ),
        secretAudit.replace('  audit_log_config {\n    ' + field + '\n  }', ''),
      ];
    }),
  ]) {
    expect(violations(auditPath, candidate), candidate).toEqual([
      'authoritative IAM',
    ]);
  }
});

test('no root or intermediate module can call the alerts or preview proposal', () => {
  for (const target of [
    '"../../modules/alerts"',
    '"../alerts/."',
    '"../\\u0061lerts"',
    '"../${var.component}"',
    'local.target',
    '"local" == var.mode ? "../alerts" : "../gcp-env"',
    '"../../modules/preview"',
    '"../preview/."',
    '"../gcp-env/../preview//"',
    '"../\\u0070review"',
    '"../pre${var.suffix}"',
    'var.mode == "staging" ? "../preview" : "../gcp-env"',
    'format("../%s", "preview")',
  ]) {
    const call = 'module"other"{source=' + target + '}';
    for (const path of [
      'infra/roots/production/main.tf',
      'infra/roots/staging/main.tf',
      'infra/modules/gcp-env/main.tf',
    ]) {
      expect(violations(path, call), call).toEqual([
        'alerts, preview or unresolved module source',
      ]);
    }
  }
});

test.each(['objectAdmin', 'admin', 'legacyBucketOwner'])(
  'rejects storage.%s on any dumps bucket regardless of the grant name or field order',
  (role) => {
    const grant = fixture('dump-admin').replace(
      'storage.admin',
      'storage.' + role,
    );
    for (const bucket of [
      '"example-db-dumps"',
      '"${var.project_id}-db-dumps"',
      '"${var.name}-dumps"',
      '"example-db-\\u0064umps"',
      'google_storage_bucket.dumps.name',
      'module.backups.bucket',
      'each.value.bucket',
      '"${each.value.bucket}"',
    ]) {
      const candidate = grant.replace('"example-db-dumps"', bucket);
      for (const text of [
        candidate,
        candidate.replace(
          /([ \t]*bucket.*)\n([ \t]*member.*)\n([ \t]*role.*)/,
          '$3\n$2\n$1',
        ),
        candidate.replace(
          'resource "google_storage_bucket_iam_member" "unsafe"',
          'resource"google_storage_bucket_iam_member""other"',
        ),
      ]) {
        expect(
          violations('infra/example.tf', fixture('allowed') + text),
        ).toEqual(['dump bucket administration']);
      }
    }
  },
);

test('unresolved dump roles need review and nested fields cannot mask a grant', () => {
  const grant = fixture('dump-admin');
  for (const candidate of [
    grant.replace('"roles/storage.admin"', 'each.value.role'),
    grant.replace('storage.admin', 'storage.\\u0061dmin'),
    grant.replace('storage.admin', 'storage.${var.role}'),
    grant.replace('  role', '  # role = "roles/storage.objectCreator"\n  role'),
    grant.replace(
      '  bucket',
      '  for_each = {\n    bucket = "example-media"\n    role = "roles/storage.objectCreator"\n  }\n  bucket',
    ),
    grant.replace(
      '  role',
      '  condition {\n    expression = "true"\n    title = "}"\n  }\n  role',
    ),
  ]) {
    expect(violations('infra/example.tf', candidate)).toEqual([
      'dump bucket administration',
    ]);
  }
  expect(
    violations(
      'infra/example.tf',
      grant.replace('storage.admin', 'storage.objectCreator'),
    ),
  ).toEqual([]);
  expect(
    violations(
      'infra/example.tf',
      grant.replace('example-db-dumps', '${var.project_id}-media'),
    ),
  ).toEqual([]);
});

test('only the private R2 proposal is allowed and production is protected', () => {
  const proposal = readSource(r2Module);
  expect(violations(r2Module, proposal)).toEqual([]);
  expect(violations('infra/roots/production/main.tf', proposal)).toEqual([
    'unreviewed R2 resource',
  ]);
  for (const candidate of [
    proposal.replace('prevent_destroy = true', 'prevent_destroy = false'),
    proposal.replace('prevent_destroy = true', '/* prevent_destroy = true */'),
    proposal.replace('prevent_destroy = true', 'prevent_destroy = var.flag'),
    proposal.replace(/enabled\s*= false/, 'enabled = true'),
    proposal.replace(/enabled\s*= false/, 'enabled = var.flag'),
    proposal + '\nresource "cloudflare_r2_custom_domain" "extra" {}',
    proposal + '\nresource "cloudflare_r2_bucket_cors" "extra" {}',
    proposal + '\nresource"cloudflare_r2_custom_domain""extra" {}',
    proposal + '\nresource "cloudflare_r2_managed_domain" "extra" {}',
  ]) {
    expect(violations(r2Module, candidate)).toEqual(['unreviewed R2 resource']);
  }
});

const validBackend = backendPolicy({
  staging: { projectId: 'example-staging' },
  production: { projectId: 'example' },
});

test('each deployment root uses only its own project bucket and state prefix', () => {
  const production = fixture('gcs');
  const staging = production.replace(
    'example-tfstate',
    'example-staging-tfstate',
  );
  const cloudflare = production.replace('"env"', '"cloudflare"');
  for (const [root, good] of Object.entries({
    staging,
    production,
    cloudflare,
  })) {
    expect(validBackend(root, [good])).toBe(true);
    for (const other of [staging, production, cloudflare]) {
      if (other !== good) expect(validBackend(root, [other])).toBe(false);
    }
    for (const change of [
      good.replace(/prefix = .*/, 'prefix = "bootstrap"'),
      good.replace(/prefix = .*/, 'prefix = "env/other"'),
      good.replace(/(prefix = "[^"]+)"/, '$1/"'),
      good.replace(/prefix = .*/, 'prefix = var.prefix'),
      good.replace('prefix =', '# prefix ='),
      good.replace('prefix =', 'prefix = "bootstrap"\n    prefix ='),
      good.replace('bucket =', 'bucket = "other-tfstate"\n    # bucket ='),
      good.replace(
        'prefix =',
        'storage_custom_endpoint = "https://example.invalid"\n    prefix =',
      ),
    ]) {
      expect(validBackend(root, [change])).toBe(false);
    }
    expect(validBackend(root, [fixture('allowed')])).toBe(false);
    expect(validBackend(root, [fixture('wrong-bucket')])).toBe(false);
    expect(validBackend(root, [fixture('local')])).toBe(false);
    expect(validBackend(root, [fixture('compact')])).toBe(false);
    expect(validBackend(root, [good, good])).toBe(false);
  }
  expect(validBackend('future', [production])).toBe(false);
});

test('GCS argument order, spacing and comments do not change the target', () => {
  const file = `terraform {
    backend "gcs" {
      prefix="env" // prefix = "bootstrap"
      /* bucket = "example-staging-tfstate" */
      bucket    =    "example-tfstate"
    }
  }`;
  expect(validBackend('production', [file])).toBe(true);
  expect(validBackend('staging', [file])).toBe(false);
});

test('only bootstrap starts locally', () => {
  for (const root of ['bootstrap-staging', 'bootstrap-production']) {
    expect(validBackend(root, [fixture('allowed')])).toBe(true);
    expect(validBackend(root, [fixture('gcs')])).toBe(false);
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

// Pin the inputs and require a separate reviewed change to activate the
// proposal. No variable, credential or deployment input can enable it.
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
      'module "runtime" { source = "../../modules/gcp-runtime" count = 0 depends_on = [module.env] env = "' +
        env +
        '" image_digest = null bootstrap_emails = "" }',
    );
    expect(root).toContain(
      'module "env" { source = "../../modules/gcp-env" env = "' +
        env +
        '" project_id = local.project.projectId region = local.project.region }',
    );
  },
);

test('only the exact API and preview services have one public invocation proposal each', () => {
  expect([...publicInvokers.keys()]).toEqual([runtimeIam, previewIam]);
  for (const [path, invoker] of publicInvokers) {
    const proposal = readSource(path);
    expect(proposal).toContain(invoker);
    expect(violations(path, proposal)).toEqual([]);
    for (const other of [
      'infra/example.tf',
      path === runtimeIam ? previewIam : runtimeIam,
    ]) {
      expect(violations(other, invoker)).toContain('public principal');
    }
    for (const change of [
      proposal + invoker,
      proposal.replace('allUsers', 'allAuthenticatedUsers'),
      proposal.replace('run.invoker', 'run.developer'),
      proposal.replace(/(api|preview)\.name/, 'worker.name'),
      proposal.replace(/(api|preview)\.project/, 'other.project'),
      proposal.replace(/(api|preview)\.location/, 'other.location'),
    ]) {
      expect(violations(path, change)).toContain('public principal');
    }
  }
});

test('preview IAM rejects additional grants, cross-project access and broader or conditional substitutions', () => {
  expect(readSource(previewIam).trim()).toBe(previewGrants);
  const roleRule = 'project Secret Manager access or unreviewed project role';
  for (const path of [
    'infra/roots/staging/main.tf',
    'infra/modules/gcp-env/main.tf',
  ]) {
    expect(violations(path, previewGrants)).toContain(roleRule);
  }
  const unconditional =
    'resource "google_project_iam_member" "extra" {\n  role = "roles/run.developer"\n  member = var.member\n}';
  expect(violations('infra/example.tf', unconditional)).toEqual([roleRule]);
  for (const candidate of [
    previewGrants + '\n' + unconditional,
    previewGrants.replace('local.emails.deployer', 'local.emails.runtime'),
    previewGrants.replace(
      'local.emails.runtime',
      'local.project.apiServiceAccount',
    ),
    previewGrants.replaceAll('local.project.projectId', 'var.project_id'),
    previewGrants.replace('data.google_project.staging.number', 'var.pool'),
    previewGrants.replace(
      'attribute.environment/preview',
      'attribute.environment/staging',
    ),
    previewGrants.replace('attribute.environment/preview', '*'),
    previewGrants.replace('preview.repository_id', 'app.repository_id'),
    previewGrants.replace('roles/run.developer', 'roles/run.admin'),
    previewGrants.replace('member   = "allUsers"', 'member   = local.member'),
    previewGrants
      .replace('resource.name == ', 'resource.name.startsWith(')
      .replace(' || ', ') || '),
    previewGrants.replace('services/tactus-preview', 'services/tactus-api'),
    previewGrants.replace('jobs/tactus-preview-', 'jobs/tactus-preview'),
    previewGrants.replace('jobs/tactus-preview-', 'jobs/tactus-'),
    previewGrants.replace('condition {', 'dynamic "condition" {'),
    previewGrants.replace(/condition \{[\s\S]+/, '}'),
    previewGrants.replace(/expression = .*/, 'expression = "true"'),
    previewGrants.replace(/expression = .*/, 'expression = var.condition'),
    previewGrants.replace('  role', '  count = var.copies\n  role'),
  ]) {
    expect(violations(previewIam, candidate)).toContain(
      'unreviewed preview IAM',
    );
  }
});

test('the preview has fixed staging identities, no fallback job and only a digest input', () => {
  const dir = 'infra/modules/preview';
  expect(readdirSync(dir).filter(activeSource).sort()).toEqual([
    'iam.tf',
    'identity.tf',
    'main.tf',
  ]);
  const declarations: string[] = [];
  const main = source(readSource(dir + '/main.tf'), declarations).replace(
    /\s+/g,
    ' ',
  );
  const identity = source(
    readSource(dir + '/identity.tf'),
    declarations,
  ).replace(/\s+/g, ' ');
  expect(declarations.map((block) => block.split('{')[0]?.trim())).toEqual([
    'terraform',
    'locals',
    'variable "placeholder_digest"',
    'resource "google_artifact_registry_repository" "preview"',
    'resource "google_cloud_run_v2_service" "preview"',
    'data "google_project" "staging"',
    'resource "google_service_account" "preview"',
    'locals',
  ]);
  expect(main).toContain(
    'locals { project = jsondecode(file("${path.module}/../../environments.json")).staging }',
  );
  expect(main).not.toMatch(
    /\b(?:default|dynamic|env|volumes|volume_mounts|vpc_access)\b/,
  );
  expect(identity).toContain(
    'data "google_project" "staging" { project_id = local.project.projectId lifecycle {',
  );
  expect(identity).toContain(
    'condition = local.project.projectId == "tactus-staging-518404" && local.project.region == "us-east1" error_message',
  );
  expect(identity).toContain(
    'for_each = toset(["runtime", "deployer"]) project = local.project.projectId account_id = "tactus-preview-${each.key}" }',
  );
  expect(identity).toContain(
    'emails = { for purpose, account in google_service_account.preview : purpose => "${account.account_id}@${account.project}.iam.gserviceaccount.com" }',
  );
  // A mock plan omits lifecycle settings.
  expect(main).toMatch(
    /lifecycle \{ ignore_changes = \[template\[0\]\.containers\[0\]\.image, client, client_version, traffic\] \} \} $/,
  );
});

test('only the image, client metadata and service traffic belong to the release process', () => {
  const file = source(readSource('infra/modules/gcp-runtime/main.tf'));
  const image = 'template[0].containers[0].image, client, client_version';
  const job = 'template[0].' + image;
  expect(
    file
      .split(/\bresource /)
      .slice(1)
      .map((resource) => [
        resource.split(' {')[0],
        ...[...resource.matchAll(/ignore_changes\s*=\s*\[(.*)\]/g)].map(
          (match) => match[1],
        ),
      ]),
  ).toEqual([
    ['"google_cloud_run_v2_service" "api"', image + ', traffic'],
    ['"google_cloud_run_v2_worker_pool" "worker"', image],
    ['"google_cloud_run_v2_job" "migrate"', job],
    ['"google_cloud_run_v2_job" "db_bootstrap"', job],
  ]);
  expect(file).toMatch(/manual_instance_count\s*=\s*var\.worker_instances/);
  expect(file).not.toContain('us-docker.pkg.dev/cloudrun/container/hello');
});

test('runtime rejects credential values and has no default provisioning address', () => {
  const variables = source(
    readSource('infra/modules/gcp-runtime/variables.tf'),
  );
  const emails = /variable "bootstrap_emails" \{([\s\S]*?)\n\}/.exec(
    variables,
  )?.[1];
  expect(emails).toMatch(/sensitive\s*=\s*true/);
  expect(emails).not.toMatch(/default\s*=/);
  const canary = 'canary-only-do-not-persist';
  const example =
    'resource "google_secret_manager_secret_version" "bad" { secret_data = "' +
    canary +
    '" }';
  expect(violations('infra/example.tf', example)).toEqual([
    'secret version',
    'credential value',
  ]);
});
