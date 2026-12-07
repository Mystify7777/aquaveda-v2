$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
Push-Location $repoRoot
try {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw "Docker CLI was not found. Install Docker Desktop and enable the WSL2 engine."
    }

    docker compose version
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose v2 is required." }

    if (-not (Test-Path ".env.compose")) {
        Copy-Item ".env.compose.example" ".env.compose"
        Write-Host "Created .env.compose"
    }

    if (-not (Test-Path "server/.env.compose")) {
        $serverEnv = Get-Content "server/.env.compose.example" -Raw
        $newSecret = {
            $bytes = New-Object byte[] 32
            $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
            try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
            [Convert]::ToBase64String($bytes)
        }
        $serverEnv = $serverEnv.Replace(
            "replace-with-a-random-local-access-secret",
            (& $newSecret)
        )
        $serverEnv = $serverEnv.Replace(
            "replace-with-a-different-random-local-refresh-secret",
            (& $newSecret)
        )
        $serverEnv = $serverEnv.Replace(
            "replace-with-canonical-base64-for-32-random-bytes",
            (& $newSecret)
        )
        Set-Content -Path "server/.env.compose" -Value $serverEnv -NoNewline -Encoding ascii
        Write-Host "Created server/.env.compose with independent local secrets"
    }

    docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw "Compose configuration is invalid." }

    docker compose up --build --detach
    if ($LASTEXITCODE -ne 0) { throw "Compose stack failed to start. Inspect: docker compose logs" }

    $ready = $false
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        $primary = docker compose exec -T mongo mongosh --quiet --eval "db.hello().isWritablePrimary" 2>$null
        if ($LASTEXITCODE -eq 0 -and ($primary | Out-String).Trim() -eq "true") {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) {
        docker compose ps
        docker compose logs --no-color
        throw "MongoDB rs0 did not become writable-primary within 180 seconds."
    }

    # Trigger Caddy's local certificate creation before exporting its trust root.
    $httpsReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        curl.exe --silent --show-error --fail --insecure https://localhost/ | Out-Null
        if ($LASTEXITCODE -eq 0) { $httpsReady = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $httpsReady) { throw "HTTPS frontend did not become ready. Inspect: docker compose logs https-proxy web" }

    $certDirectory = Join-Path $env:LOCALAPPDATA "AquaVeda"
    New-Item -ItemType Directory -Force -Path $certDirectory | Out-Null
    $certPath = Join-Path $certDirectory "caddy-local-root.crt"
    docker compose cp "https-proxy:/data/caddy/pki/authorities/local/root.crt" $certPath
    if ($LASTEXITCODE -ne 0) {
        throw "Could not export Caddy's local root certificate. Inspect: docker compose logs https-proxy"
    }

    Import-Certificate -FilePath $certPath -CertStoreLocation "Cert:\CurrentUser\Root" | Out-Null

    Write-Host ""
    Write-Host "Compose stack is running."
    Write-Host "Frontend: https://localhost"
    Write-Host "API:      https://localhost:5443"
    Write-Host "MongoDB:  localhost:27017 (rs0)"
    Write-Host ""
    Write-Host "Open a new browser window at https://localhost. The API is https://localhost:5443."
    Write-Host "Stop without deleting data: docker compose down"
    Write-Host "Delete all local data:       docker compose down -v"
}
finally {
    Pop-Location
}
