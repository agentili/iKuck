[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$EnvFile
)

$ErrorActionPreference = 'Stop'
$script:ValidationErrors = New-Object 'System.Collections.Generic.List[string]'

function Add-ValidationError {
    param([string]$Message)

    [void]$script:ValidationErrors.Add($Message)
}

function Test-PlaceholderValue {
    param([string]$Value)

    if ([string]::IsNullOrWhiteSpace($Value)) { return $true }
    return $Value -match '(?i)replace-with|change[-_]?me|your[-_]?value|<[^>]+>|example\.com|\.example$'
}

function Read-EnvironmentFile {
    param([string]$Path)

    $values = @{}
    $lineNumber = 0
    foreach ($rawLine in Get-Content -LiteralPath $Path) {
        $lineNumber++
        $line = $rawLine.Trim()
        if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }

        if ($line -notmatch '^(?<key>[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?<value>.*)$') {
            Add-ValidationError "Line $lineNumber is not a valid KEY=VALUE assignment"
            continue
        }

        $key = $Matches['key']
        $value = $Matches['value'].Trim()
        if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        $values[$key] = $value
    }

    return $values
}

function Get-Value {
    param(
        [hashtable]$Values,
        [string]$Name
    )

    if ($Values.ContainsKey($Name)) { return [string]$Values[$Name] }
    return $null
}

function Require-ProductionValue {
    param(
        [hashtable]$Values,
        [string]$Name
    )

    $value = Get-Value -Values $Values -Name $Name
    if (Test-PlaceholderValue -Value $value) {
        Add-ValidationError "$Name is missing or still contains a placeholder"
    }
    return $value
}

function Test-ProductionDomain {
    param([string]$Domain)

    if ([string]::IsNullOrWhiteSpace($Domain)) {
        Add-ValidationError 'APP_DOMAIN is missing'
        return
    }
    if ($Domain -match '(?i)^(https?://|localhost|127\.0\.0\.1$)' -or $Domain -match '[/ :@]') {
        Add-ValidationError 'APP_DOMAIN must be a hostname without scheme, port, path or localhost'
        return
    }
    if ($Domain.Length -gt 253 -or $Domain.Split('.').Count -lt 2) {
        Add-ValidationError 'APP_DOMAIN must be a fully qualified domain name'
        return
    }
    foreach ($label in $Domain.Split('.')) {
        if ($label.Length -gt 63 -or $label -notmatch '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$') {
            Add-ValidationError 'APP_DOMAIN contains an invalid hostname label'
            return
        }
    }
    if ($Domain.Split('.')[-1].Length -lt 2) {
        Add-ValidationError 'APP_DOMAIN must end with a valid top-level domain'
    }
}

function Test-PrivateServiceUrl {
    param(
        [hashtable]$Values,
        [string]$Name,
        [string]$ExpectedHost,
        [string[]]$AllowedSchemes
    )

    $value = Get-Value -Values $Values -Name $Name
    if ([string]::IsNullOrWhiteSpace($value)) { return }

    try {
        $uri = [System.Uri]::new($value)
    }
    catch {
        Add-ValidationError "$Name is not a valid service URL"
        return
    }

    if ($AllowedSchemes -notcontains $uri.Scheme -or $uri.Host -ne $ExpectedHost) {
        Add-ValidationError "$Name must use an internal Compose host named '$ExpectedHost'"
    }
}

if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    Write-Error "Environment file not found: $EnvFile"
    exit 1
}

$resolvedEnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$values = Read-EnvironmentFile -Path $resolvedEnvFile

$null = Require-ProductionValue -Values $values -Name 'APP_DOMAIN'
$null = Require-ProductionValue -Values $values -Name 'POSTGRES_DB'
$null = Require-ProductionValue -Values $values -Name 'POSTGRES_USER'
$postgresPassword = Require-ProductionValue -Values $values -Name 'POSTGRES_PASSWORD'

Test-ProductionDomain -Domain (Get-Value -Values $values -Name 'APP_DOMAIN')

if ($null -ne $postgresPassword -and $postgresPassword -match '[@:/?#]') {
    Add-ValidationError 'POSTGRES_PASSWORD contains URL-reserved characters and cannot be embedded safely in DATABASE_URL'
}

$sampleFile = [System.IO.Path]::GetFileName($resolvedEnvFile) -match '(?i)\.example$|\.sample$'
foreach ($providerSecretName in @('SMTP_PASS', 'OPENAI_API_KEY', 'PUSH_VAPID_PRIVATE_KEY')) {
    $providerSecret = Get-Value -Values $values -Name $providerSecretName
    if ($sampleFile -and -not [string]::IsNullOrWhiteSpace($providerSecret)) {
        Add-ValidationError "$providerSecretName must be empty in a committed sample file"
    }
}

$pushEnabled = Get-Value -Values $values -Name 'PUSH_ENABLED'
if (-not [string]::IsNullOrWhiteSpace($pushEnabled) -and $pushEnabled -notin @('true', 'false')) {
    Add-ValidationError 'PUSH_ENABLED must be true or false'
}
if ($pushEnabled -eq 'true') {
    $publicKey = Get-Value -Values $values -Name 'PUSH_VAPID_PUBLIC_KEY'
    $privateKey = Get-Value -Values $values -Name 'PUSH_VAPID_PRIVATE_KEY'
    $subject = Get-Value -Values $values -Name 'PUSH_VAPID_SUBJECT'
    if ($publicKey -notmatch '^[A-Za-z0-9_-]{87}$') { Add-ValidationError 'PUSH_VAPID_PUBLIC_KEY must be a VAPID public key' }
    if ($privateKey -notmatch '^[A-Za-z0-9_-]{43}$') { Add-ValidationError 'PUSH_VAPID_PRIVATE_KEY must be a VAPID private key' }
    if ($subject -notmatch '^(mailto:[^@\s]+@[^@\s]+|https://[^\s]+)$') { Add-ValidationError 'PUSH_VAPID_SUBJECT must use mailto or HTTPS' }
}

# Email/SMTP (ADR-001): optional as a whole, but every part that is set must
# be coherent, mirroring backend/src/config.ts and providers/factory.ts.
# SMTP_HOST and EMAIL_FROM enable delivery only together; SMTP_USER and
# SMTP_PASS must be paired. Absence of SMTP is allowed here (guest/Google-only
# deployments): the API emits an explicit production startup warning instead.
$smtpHost = Get-Value -Values $values -Name 'SMTP_HOST'
$smtpPort = Get-Value -Values $values -Name 'SMTP_PORT'
$smtpUser = Get-Value -Values $values -Name 'SMTP_USER'
$smtpPass = Get-Value -Values $values -Name 'SMTP_PASS'
$emailFrom = Get-Value -Values $values -Name 'EMAIL_FROM'
$smtpTimeoutMs = Get-Value -Values $values -Name 'SMTP_TIMEOUT_MS'
if ((-not [string]::IsNullOrWhiteSpace($smtpHost)) -ne (-not [string]::IsNullOrWhiteSpace($emailFrom))) {
    Add-ValidationError 'SMTP_HOST and EMAIL_FROM must be set together to enable email delivery'
}
if (-not [string]::IsNullOrWhiteSpace($emailFrom) -and $emailFrom -notmatch '^([^<>]*<[^<>\s@]+@[^<>\s@]+\.[^<>\s]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s]+)$') {
    Add-ValidationError 'EMAIL_FROM must be a valid sender address'
}
if ((-not [string]::IsNullOrWhiteSpace($smtpUser)) -ne (-not [string]::IsNullOrWhiteSpace($smtpPass))) {
    Add-ValidationError 'SMTP_USER and SMTP_PASS must be set together (or both left empty)'
}
$parsedPort = 0
if (-not [string]::IsNullOrWhiteSpace($smtpPort) -and (-not [int]::TryParse($smtpPort, [ref]$parsedPort) -or $parsedPort -lt 1 -or $parsedPort -gt 65535)) {
    Add-ValidationError 'SMTP_PORT must be an integer between 1 and 65535'
}
$parsedTimeout = 0
if (-not [string]::IsNullOrWhiteSpace($smtpTimeoutMs) -and (-not [int]::TryParse($smtpTimeoutMs, [ref]$parsedTimeout) -or $parsedTimeout -lt 100 -or $parsedTimeout -gt 120000)) {
    Add-ValidationError 'SMTP_TIMEOUT_MS must be an integer between 100 and 120000'
}

Test-PrivateServiceUrl -Values $values -Name 'DATABASE_URL' -ExpectedHost 'postgres' -AllowedSchemes @('postgres', 'postgresql')
Test-PrivateServiceUrl -Values $values -Name 'REDIS_URL' -ExpectedHost 'redis' -AllowedSchemes @('redis', 'rediss')

if ($script:ValidationErrors.Count -gt 0) {
    foreach ($validationError in $script:ValidationErrors) {
        Write-Error "Production configuration invalid: $validationError"
    }
    exit 1
}

Write-Output "Production configuration valid: $resolvedEnvFile"
exit 0
