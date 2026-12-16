$ErrorActionPreference = 'Stop'

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$validatorPath = Join-Path $PSScriptRoot 'validate-production-config.ps1'
$temporaryDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("ikuck-config-test-" + [guid]::NewGuid().ToString('N'))

New-Item -ItemType Directory -Path $temporaryDirectory | Out-Null

try {
    $validConfig = @'
APP_DOMAIN=app.ikuck.it
POSTGRES_DB=ikuck
POSTGRES_USER=ikuck
POSTGRES_PASSWORD=local-safe-password-123
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
EMAIL_FROM=
SMTP_TIMEOUT_MS=10000
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.5
'@

    function Invoke-Validator {
        param(
            [Parameter(Mandatory = $true)][string]$Content,
            [string]$FileName = 'config.env'
        )

        $envFile = Join-Path $temporaryDirectory $FileName
        [System.IO.File]::WriteAllText($envFile, $Content.Trim() + [Environment]::NewLine)
        $previousErrorActionPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $powerShellPath = (Get-Process -Id $PID).Path
            if ([string]::IsNullOrWhiteSpace($powerShellPath)) {
                $powerShellPath = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell.exe' }
            }
            $output = & $powerShellPath -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $validatorPath -EnvFile $envFile 2>&1 | Out-String
        }
        finally {
            $ErrorActionPreference = $previousErrorActionPreference
        }
        return [pscustomobject]@{
            ExitCode = $LASTEXITCODE
            Output = $output
        }
    }

    function Assert-Valid {
        param([string]$Name, [string]$Content, [string]$FileName = 'config.env')

        $result = Invoke-Validator -Content $Content -FileName $FileName
        if ($result.ExitCode -ne 0) {
            throw "Expected '$Name' to pass, but it failed: $($result.Output)"
        }
        Write-Host "PASS: $Name"
    }

    function Assert-Invalid {
        param([string]$Name, [string]$Content, [string]$FileName = 'config.env')

        $result = Invoke-Validator -Content $Content -FileName $FileName
        if ($result.ExitCode -eq 0) {
            throw "Expected '$Name' to fail, but it passed"
        }
        Write-Host "PASS: $Name"
    }

    Assert-Valid -Name 'push disabled without VAPID keys' -Content ($validConfig + "`nPUSH_ENABLED=false")
    Assert-Invalid -Name 'push enabled without VAPID keys' -Content ($validConfig + "`nPUSH_ENABLED=true")
    Assert-Invalid -Name 'invalid push flag' -Content ($validConfig + "`nPUSH_ENABLED=yes")
    $pushConfig = $validConfig + "`nPUSH_ENABLED=true`nPUSH_VAPID_PUBLIC_KEY=" + ('A' * 87) + "`nPUSH_VAPID_PRIVATE_KEY=" + ('B' * 43) + "`nPUSH_VAPID_SUBJECT=mailto:push@ikuck.it"
    Assert-Valid -Name 'push configuration' -Content $pushConfig
    Assert-Invalid -Name 'VAPID private key in sample' -FileName '.env.example' -Content $pushConfig
    Assert-Valid -Name 'valid HTTPS deployment domain' -Content $validConfig
    Assert-Invalid -Name 'unchanged example database password' -Content ($validConfig -replace "(?m)^POSTGRES_PASSWORD=.*$", 'POSTGRES_PASSWORD=replace-with-a-unique-long-database-password')
    Assert-Invalid -Name 'missing database user' -Content ($validConfig -replace "(?m)^POSTGRES_USER=.*\r?\n", '')
    Assert-Invalid -Name 'provider key in committed sample file' -FileName '.env.example' -Content ($validConfig -replace "(?m)^SMTP_PASS=.*$", 'SMTP_PASS=sample-secret-value')
    Assert-Valid -Name 'email disabled without SMTP (guest/Google only)' -Content ($validConfig + "`nPUSH_ENABLED=false")
    $smtpConfig = $validConfig -replace "(?m)^SMTP_HOST=.*$", 'SMTP_HOST=smtp.example.test' -replace "(?m)^EMAIL_FROM=.*$", 'EMAIL_FROM=noreply@app.example.test' -replace "(?m)^SMTP_PORT=.*$", 'SMTP_PORT=465'
    Assert-Valid -Name 'unauthenticated SMTP relay configuration' -Content $smtpConfig
    Assert-Valid -Name 'authenticated SMTP configuration' -Content ($smtpConfig + "`nSMTP_USER=smtp-user`nSMTP_PASS=app-secret")
    Assert-Valid -Name 'named SMTP sender configuration' -Content ($smtpConfig -replace "(?m)^EMAIL_FROM=.*$", 'EMAIL_FROM=iKuck <noreply@app.example.test>')
    Assert-Invalid -Name 'SMTP host without sender' -Content ($validConfig -replace "(?m)^SMTP_HOST=.*$", 'SMTP_HOST=smtp.example.test')
    Assert-Invalid -Name 'SMTP sender without host' -Content ($validConfig -replace "(?m)^EMAIL_FROM=.*$", 'EMAIL_FROM=noreply@app.example.test')
    Assert-Invalid -Name 'invalid SMTP sender' -Content ($smtpConfig -replace "(?m)^EMAIL_FROM=.*$", 'EMAIL_FROM=not-an-email')
    Assert-Invalid -Name 'SMTP user without password' -Content ($smtpConfig + "`nSMTP_USER=smtp-user")
    Assert-Invalid -Name 'SMTP password without user' -Content ($smtpConfig + "`nSMTP_PASS=app-secret")
    Assert-Invalid -Name 'invalid SMTP port' -Content ($smtpConfig -replace "(?m)^SMTP_PORT=.*$", 'SMTP_PORT=70000')
    Assert-Invalid -Name 'invalid SMTP timeout' -Content ($smtpConfig -replace "(?m)^SMTP_TIMEOUT_MS=.*$", 'SMTP_TIMEOUT_MS=99')
    Assert-Invalid -Name 'database URL outside private Compose network' -Content ($validConfig + "`nDATABASE_URL=postgres://ikuck:password@db.example.com:5432/ikuck")
    Assert-Invalid -Name 'invalid production domain' -Content ($validConfig -replace "(?m)^APP_DOMAIN=.*$", 'APP_DOMAIN=http://localhost:8080')
}
finally {
    Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host 'All production configuration validation tests passed.'
