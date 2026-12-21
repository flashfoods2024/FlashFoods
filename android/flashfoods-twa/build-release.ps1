$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$keystorePath = Join-Path $projectRoot "keys\flashfoods-upload.p12"
$secretPath = Join-Path $projectRoot "keys\upload-password.dpapi"
$previousKeystorePassword = $env:BUBBLEWRAP_KEYSTORE_PASSWORD
$previousKeyPassword = $env:BUBBLEWRAP_KEY_PASSWORD
$passwordPointer = [IntPtr]::Zero
$pushedLocation = $false

try {
  if (-not (Test-Path $keystorePath)) {
    throw "Upload keystore not found at $keystorePath. Restore it from your secure backup."
  }

  if ($previousKeystorePassword -and $previousKeyPassword) {
    # Caller-provided signing credentials are already available.
  } elseif ($previousKeystorePassword -or $previousKeyPassword) {
    throw "Set both BUBBLEWRAP_KEYSTORE_PASSWORD and BUBBLEWRAP_KEY_PASSWORD, or unset both."
  } else {
    if (-not (Test-Path $secretPath)) {
      throw "DPAPI signing secret not found at $secretPath. Restore it under the same Windows user or provide both Bubblewrap password environment variables."
    }

    $encryptedPassword = [System.IO.File]::ReadAllText($secretPath)
    $securePassword = ConvertTo-SecureString -String $encryptedPassword
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    $env:BUBBLEWRAP_KEYSTORE_PASSWORD = $password
    $env:BUBBLEWRAP_KEY_PASSWORD = $password
  }

  Push-Location $projectRoot
  $pushedLocation = $true
  & npx --yes @bubblewrap/cli@1.28.1 build
  if ($LASTEXITCODE -ne 0) {
    throw "Bubblewrap build failed with exit code $LASTEXITCODE."
  }
} finally {
  if ($pushedLocation) {
    Pop-Location
  }
  if ($null -eq $previousKeystorePassword) {
    Remove-Item Env:\BUBBLEWRAP_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
  } else {
    $env:BUBBLEWRAP_KEYSTORE_PASSWORD = $previousKeystorePassword
  }
  if ($null -eq $previousKeyPassword) {
    Remove-Item Env:\BUBBLEWRAP_KEY_PASSWORD -ErrorAction SilentlyContinue
  } else {
    $env:BUBBLEWRAP_KEY_PASSWORD = $previousKeyPassword
  }
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  Remove-Variable password, securePassword, encryptedPassword -ErrorAction SilentlyContinue
}
