param(
    [Parameter(Mandatory = $true)]
    [string]$OutputDirectory,
    [Parameter(Mandatory = $true)]
    [string]$NodeDirectory
)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$output = New-Item -ItemType Directory -Force -Path $OutputDirectory
$version = (Get-Content -LiteralPath (Join-Path $projectDir 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable package version.' }

$name = "MyAnki-v$version-windows-x64"
$work = New-Item -ItemType Directory -Path (Join-Path $output.FullName ('build-' + [guid]::NewGuid()))
$bundle = New-Item -ItemType Directory -Path (Join-Path $work.FullName $name)
$runtime = New-Item -ItemType Directory -Path (Join-Path $bundle.FullName 'runtime')
$modules = New-Item -ItemType Directory -Path (Join-Path $bundle.FullName 'node_modules')
$docs = New-Item -ItemType Directory -Path (Join-Path $bundle.FullName 'docs')

foreach ($nameToCopy in @('public', 'lib', 'server.js', 'start.bat', 'README.md', 'LICENSE')) {
    Copy-Item -LiteralPath (Join-Path $projectDir $nameToCopy) -Destination $bundle.FullName -Recurse
}
Copy-Item -LiteralPath (Join-Path $projectDir 'docs/myanki-dashboard.jpg') -Destination $docs.FullName
Copy-Item -LiteralPath (Join-Path $projectDir 'node_modules/xlsx') -Destination $modules.FullName -Recurse
Copy-Item -LiteralPath (Join-Path $NodeDirectory 'node.exe') -Destination $runtime.FullName
Copy-Item -LiteralPath (Join-Path $NodeDirectory 'LICENSE') -Destination $runtime.FullName

$archivePath = Join-Path $output.FullName "$name.zip"
Compress-Archive -LiteralPath $bundle.FullName -DestinationPath $archivePath -CompressionLevel Optimal

# Validate a fresh extraction whose path contains spaces, using the runtime inside it.
$extractPath = Join-Path $work.FullName 'smoke test'
Expand-Archive -LiteralPath $archivePath -DestinationPath $extractPath
$extracted = Join-Path $extractPath $name
$bundledNode = Join-Path $extracted 'runtime/node.exe'
Push-Location -LiteralPath $extracted
try {
    @'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createAppServer } = require('./server');

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.equal(fs.existsSync('data'), false);
  assert.equal(fs.existsSync('decks'), false);
  const app = createAppServer({ baseDir: process.cwd(), port: 0 });
  const { url } = await app.start();
  try {
    const home = await fetch(url);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /MyAnki/);
    const decks = await (await fetch(`${url}/api/decks`)).json();
    assert.deepEqual(decks.decks, []);
    const imported = await fetch(`${url}/api/decks/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'SmokeTest.csv',
        base64Data: Buffer.from('question,answer\nTwo plus two?,Four\n', 'utf8').toString('base64'),
      }),
    });
    assert.equal(imported.status, 200);
    const queue = await (await fetch(`${url}/api/study-queue`)).json();
    assert.equal(queue.cards.length, 1);
    console.log(`Portable ZIP verified with bundled ${process.version}.`);
  } finally {
    await app.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
'@ | & $bundledNode -
    if ($LASTEXITCODE -ne 0) { throw "Portable ZIP smoke test failed ($LASTEXITCODE)." }
} finally {
    Pop-Location
}

$checksum = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$archivePath.sha256" -Value "$checksum  $name.zip" -Encoding ascii
