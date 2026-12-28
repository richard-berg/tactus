#!/usr/bin/env pwsh
# Creates the Tactus milestones, GitHub Project, and project fields. Safe to re-run.
# Prerequisite: gh auth refresh -s project
param(
    [string]$Owner = 'richard-berg',
    [string]$Repo = 'tactus-project/tactus',
    [string]$Title = 'Tactus'
)
$ErrorActionPreference = 'Stop'

function Invoke-Gh {
    $out = & gh @args
    if ($LASTEXITCODE -ne 0) { throw "gh $($args -join ' ') failed" }
    $out
}

# --- Milestones (phases) ---
$milestones = @(
    @{ title = 'Phase 0: Evaluation'; due_on = '2027-03-31T00:00:00Z'; description = 'Import-first evaluation on real Cantori data, operator-only (ADR-024).' }
    @{ title = 'Phase 1: Cutover'; due_on = '2027-09-01T00:00:00Z'; description = 'Everything needed for the Sept 2027 big-bang cutover.' }
    @{ title = 'v1.x'; description = 'Post-cutover v1 work, e.g. the ledger (ADR-035).' }
    @{ title = 'v2'; description = 'Later ideas recorded in the product requirements and ADRs.' }
    @{ title = 'Ongoing'; description = 'Ops, chores, and maintenance with no phase.' }
)
$existingMs = Invoke-Gh api "repos/$Repo/milestones?state=all&per_page=100" --jq '.[].title'
foreach ($m in $milestones) {
    if ($existingMs -contains $m.title) { continue }
    $fields = @('-f', "title=$($m.title)", '-f', "description=$($m.description)")
    if ($m.due_on) { $fields += @('-f', "due_on=$($m.due_on)") }
    Invoke-Gh api "repos/$Repo/milestones" -X POST @fields | Out-Null
    Write-Host "Created milestone: $($m.title)"
}

# --- Project ---
$projects = (Invoke-Gh project list --owner $Owner --format json | ConvertFrom-Json).projects
$project = $projects | Where-Object title -eq $Title | Select-Object -First 1
if (-not $project) {
    $project = Invoke-Gh project create --owner $Owner --title $Title --format json | ConvertFrom-Json
    Write-Host "Created project #$($project.number)"
}
$num = $project.number
Invoke-Gh project link $num --owner $Owner --repo $Repo | Out-Null

# --- Custom fields ---
$fields = (Invoke-Gh project field-list $num --owner $Owner --format json --limit 100 | ConvertFrom-Json).fields
$wantFields = @(
    @{ name = 'Priority'; type = 'SINGLE_SELECT'; options = 'P0,P1,P2' }
    @{ name = 'Size'; type = 'SINGLE_SELECT'; options = 'XS,S,M,L' }
    @{ name = 'Executor'; type = 'SINGLE_SELECT'; options = 'Agent,Operator,Pair' }
    @{ name = 'Workstream'; type = 'SINGLE_SELECT'; options = 'foundations,security,data-model,audience,import,reports-notify,mail,web,mobile,infra,docs-support,admin' }
    @{ name = 'ADRs'; type = 'TEXT' }
    @{ name = 'Target date'; type = 'DATE' }
)
foreach ($f in $wantFields) {
    if ($fields.name -contains $f.name) { continue }
    $cmd = @('project', 'field-create', $num, '--owner', $Owner, '--name', $f.name, '--data-type', $f.type)
    if ($f.options) { $cmd += @('--single-select-options', $f.options) }
    Invoke-Gh @cmd | Out-Null
    Write-Host "Created field: $($f.name)"
}

# --- Status options (built-in field; replacing options resets item statuses, so only on mismatch) ---
$statusOptions = @(
    @{ name = 'Backlog'; color = 'GRAY'; description = 'Captured; not yet specified' }
    @{ name = 'Needs spec'; color = 'YELLOW'; description = 'Being written up as a self-contained spec' }
    @{ name = 'Ready'; color = 'BLUE'; description = 'Spec complete (Definition of Ready); blockers may still be open; only the operator sets this' }
    @{ name = 'In progress'; color = 'ORANGE'; description = 'Being built' }
    @{ name = 'In review'; color = 'PURPLE'; description = 'PR open; awaiting operator review' }
    @{ name = 'Blocked'; color = 'RED'; description = 'In-flight work stalled on a blocked-by issue or an operator decision' }
    @{ name = 'Done'; color = 'GREEN'; description = 'Meets the Definition of Done' }
)
$status = $fields | Where-Object name -eq 'Status' | Select-Object -First 1
$current = @($status.options.name)
if (($current -join '|') -ne (($statusOptions.name) -join '|')) {
    $body = @{
        query     = 'mutation($fieldId: ID!, $opts: [ProjectV2SingleSelectFieldOptionInput!]) { updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $opts }) { projectV2Field { ... on ProjectV2SingleSelectField { options { name } } } } }'
        variables = @{ fieldId = $status.id; opts = $statusOptions }
    } | ConvertTo-Json -Depth 5
    $body | gh api graphql --input - | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Updating Status options failed; set them by hand in the project settings.' }
    Write-Host 'Set Status options'
}

Write-Host @"

Project #$num is ready: https://github.com/users/$Owner/projects/$num
Views and built-in workflows can't be created through the API. Set them up by hand
as described in docs/technical-design.md, ADR-020 ("Project tracking").
"@
