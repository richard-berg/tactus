#!/usr/bin/env pwsh
# Lists the agent frontier: open issues with Status = Ready, Executor = Agent, and every
# blocked-by issue closed (ADR-020 agent gate). Sorted by Priority, then by how much Ready
# agent work each issue transitively unblocks, then by number.
#   -Issue <n> -SetStatus <name>  sets issue n's project Status instead (e.g. 'In progress').
#   -Blocked                      also lists Ready agent issues that still have open blockers.
#   -Briefed                      lists only issues labeled agent-brief (safe for cheap models; AGENTS.md).
#   -Json                         emits JSON instead of a table.
#   -Executor <name>              Agent (default), Pair, Operator, or Any; the driver lists its own work with Pair.
#   -Status <name>                Ready (default), or another Status, e.g. 'In progress'.
[CmdletBinding(PositionalBinding = $false)]
param(
    # The project belongs to the operator. Its issues belong to the organization.
    [string]$Owner = 'richard-berg',
    [string]$RepoOwner = 'tactus-project',
    [string]$Repo = 'tactus',
    [int]$Project = 1,
    [int]$Issue,
    [string]$SetStatus,
    [switch]$Blocked,
    [switch]$Briefed,
    [switch]$Json,
    [string]$Executor = 'Agent',
    [string]$Status = 'Ready'
)
$ErrorActionPreference = 'Stop'

function Invoke-Gql([string]$Query, [hashtable]$Vars = @{}) {
    $ghArgs = @('api', 'graphql', '-f', "query=$Query")
    foreach ($k in $Vars.Keys) { if ($null -ne $Vars[$k]) { $ghArgs += @('-F', "$k=$($Vars[$k])") } }
    $out = gh @ghArgs
    if ($LASTEXITCODE -ne 0) { throw "gh api graphql failed: $out" }
    $out | ConvertFrom-Json
}

$projectQuery = @'
query($owner: String!, $number: Int!, $cursor: String) {
  user(login: $owner) { projectV2(number: $number) {
    id
    field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } }
    items(first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        executor: fieldValueByName(name: "Executor") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        priority: fieldValueByName(name: "Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        size: fieldValueByName(name: "Size") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        content { ... on Issue { number state repository { nameWithOwner } } }
      }
    }
  } }
}
'@

$items = @(); $cursor = $null; $proj = $null
do {
    $r = (Invoke-Gql $projectQuery @{ owner = $Owner; number = $Project; cursor = $cursor }).data.user.projectV2
    $proj = $r; $items += $r.items.nodes
    $cursor = $r.items.pageInfo.endCursor
} while ($r.items.pageInfo.hasNextPage)
$items = $items | Where-Object { $_.content.number -and $_.content.repository.nameWithOwner -eq "$RepoOwner/$Repo" }

if ($Issue -or $SetStatus) {
    if (-not ($Issue -and $SetStatus)) { throw 'Usage: -Issue <n> -SetStatus <status name>' }
    $n = $Issue; $name = $SetStatus
    $item = $items | Where-Object { $_.content.number -eq $n }
    if (-not $item) { throw "Issue #$n is not in project $Project" }
    $opt = $proj.field.options | Where-Object { $_.name -eq $name }
    if (-not $opt) { throw "Unknown Status '$name'. Options: $($proj.field.options.name -join ', ')" }
    gh project item-edit --project-id $proj.id --id $item.id --field-id $proj.field.id --single-select-option-id $opt.id | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Failed to set #$n to '$name'" }
    "#$n -> $name"
    return
}

$issueQuery = @'
query($owner: String!, $repo: String!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    issues(first: 100, after: $cursor, states: OPEN) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title
        labels(first: 30) { nodes { name } }
        parent { number title subIssuesSummary { total completed } }
        blockedBy(first: 50) { nodes { number state } }
      }
    }
  }
}
'@
$issues = @{}; $cursor = $null
do {
    $r = (Invoke-Gql $issueQuery @{ owner = $RepoOwner; repo = $Repo; cursor = $cursor }).data.repository.issues
    foreach ($i in $r.nodes) { $issues[[int]$i.number] = $i }
    $cursor = $r.pageInfo.endCursor
} while ($r.pageInfo.hasNextPage)

$ready = @{}
foreach ($it in $items) {
    $n = [int]$it.content.number
    if ($it.content.state -eq 'OPEN' -and $it.status.name -eq $Status -and ($Executor -eq 'Any' -or $it.executor.name -eq $Executor) -and $issues[$n]) {
        $ready[$n] = $it
    }
}

$openBlockers = @{}
foreach ($n in $ready.Keys) {
    $openBlockers[$n] = @($issues[$n].blockedBy.nodes | Where-Object state -eq 'OPEN' | ForEach-Object { [int]$_.number })
}

# Transitive count of Ready agent issues that each issue blocks.
$dependents = @{}
foreach ($n in $ready.Keys) { $dependents[$n] = @() }
foreach ($n in $ready.Keys) { foreach ($b in $openBlockers[$n]) { if ($ready[$b]) { $dependents[$b] += $n } } }
function Get-Reach([int]$n, [hashtable]$seen) {
    foreach ($d in $dependents[$n]) { if (-not $seen[$d]) { $seen[$d] = $true; Get-Reach $d $seen } }
}

$rows = foreach ($n in $ready.Keys) {
    $isBlocked = $openBlockers[$n].Count -gt 0
    if ($isBlocked -and -not $Blocked) { continue }
    $hasBrief = @($issues[$n].labels.nodes.name) -contains 'agent-brief'
    if ($Briefed -and -not $hasBrief) { continue }
    $seen = @{}; Get-Reach $n $seen
    $p = $issues[$n].parent
    [pscustomobject]@{
        Issue     = $n
        Priority  = $ready[$n].priority.name
        Size      = $ready[$n].size.name
        Unblocks  = $seen.Count
        Brief     = if ($hasBrief) { 'yes' } else { '' }
        Epic      = if ($p) { "#$($p.number) ($($p.subIssuesSummary.completed)/$($p.subIssuesSummary.total))" } else { '' }
        BlockedBy = ($openBlockers[$n] | ForEach-Object { "#$_" }) -join ' '
        Title     = $issues[$n].title -replace '^\[Task\]\s*', ''
    }
}
$rows = @($rows | Sort-Object @{ e = { [bool]$_.BlockedBy } }, Priority, @{ e = 'Unblocks'; Descending = $true }, Issue)

if ($Json) { ConvertTo-Json -InputObject $rows -Depth 3; return }
if (-not $rows) { "No unblocked issues have Status '$Status' and Executor '$Executor'."; return }
$rows | Format-Table -AutoSize -Wrap | Out-String -Width 200
