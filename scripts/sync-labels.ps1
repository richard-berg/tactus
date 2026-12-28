#!/usr/bin/env pwsh
# Syncs repo labels from .github/labels.json. -Prune also deletes labels not in the file.
param(
    [string]$Repo = 'tactus-project/tactus',
    [switch]$Prune
)
$ErrorActionPreference = 'Stop'

$wanted = Get-Content (Join-Path $PSScriptRoot '..' '.github' 'labels.json') -Raw | ConvertFrom-Json
$tooLong = $wanted | Where-Object { $_.description.Length -gt 100 }
if ($tooLong) { throw "Label descriptions over GitHub's 100-char limit: $($tooLong.name -join ', ')" }
foreach ($l in $wanted) {
    gh label create $l.name --repo $Repo --color $l.color --description $l.description --force
    if ($LASTEXITCODE -ne 0) { throw "Failed to sync label '$($l.name)'" }
}

if ($Prune) {
    $existing = gh label list --repo $Repo --limit 500 --json name | ConvertFrom-Json
    foreach ($e in $existing) {
        if ($wanted.name -notcontains $e.name) {
            gh label delete $e.name --repo $Repo --yes
            if ($LASTEXITCODE -ne 0) { throw "Failed to delete label '$($e.name)'" }
        }
    }
}
