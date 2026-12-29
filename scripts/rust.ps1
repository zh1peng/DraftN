$toolRoot = Join-Path $PSScriptRoot '../.tools'
if (Test-Path "$toolRoot/cargo/bin/cargo.exe") {
    $env:CARGO_HOME = (Resolve-Path "$toolRoot/cargo").Path
    $env:RUSTUP_HOME = (Resolve-Path "$toolRoot/rustup").Path
    $env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
}
