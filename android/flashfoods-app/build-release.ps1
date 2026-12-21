$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$keystorePath = Join-Path $projectRoot "..\flashfoods-twa\keys\flashfoods-upload.p12"
$secretPath = Join-Path $projectRoot "..\flashfoods-twa\keys\upload-password.dpapi"
$previousKeystorePath = $env:FLASHFOODS_KEYSTORE_PATH
$previousKeystorePassword = $env:FLASHFOODS_KEYSTORE_PASSWORD
$previousKeyPassword = $env:FLASHFOODS_KEY_PASSWORD
$passwordPointer = [IntPtr]::Zero
$pushedLocation = $false

try {
    if (-not (Test-Path $keystorePath)) {
        throw "Upload keystore not found at $keystorePath."
    }
    if (-not (Test-Path $secretPath)) {
        throw "DPAPI signing secret not found at $secretPath."
    }

    $encryptedPassword = [System.IO.File]::ReadAllText($secretPath)
    $securePassword = ConvertTo-SecureString -String $encryptedPassword
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)

    $env:FLASHFOODS_KEYSTORE_PATH = (Resolve-Path $keystorePath).Path
    $env:FLASHFOODS_KEYSTORE_PASSWORD = $password
    $env:FLASHFOODS_KEY_PASSWORD = $password

    Push-Location $projectRoot
    $pushedLocation = $true
    & .\gradlew.bat assembleRelease
    if ($LASTEXITCODE -ne 0) {
        throw "Release APK build failed with exit code $LASTEXITCODE."
    }
    Copy-Item "app\build\outputs\apk\release\app-release.apk" "app-release-signed.apk" -Force
} finally {
    if ($pushedLocation) {
        Pop-Location
    }
    if ($null -eq $previousKeystorePath) {
        Remove-Item Env:\FLASHFOODS_KEYSTORE_PATH -ErrorAction SilentlyContinue
    } else {
        $env:FLASHFOODS_KEYSTORE_PATH = $previousKeystorePath
    }
    if ($null -eq $previousKeystorePassword) {
        Remove-Item Env:\FLASHFOODS_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
    } else {
        $env:FLASHFOODS_KEYSTORE_PASSWORD = $previousKeystorePassword
    }
    if ($null -eq $previousKeyPassword) {
        Remove-Item Env:\FLASHFOODS_KEY_PASSWORD -ErrorAction SilentlyContinue
    } else {
        $env:FLASHFOODS_KEY_PASSWORD = $previousKeyPassword
    }
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    Remove-Variable password, securePassword, encryptedPassword -ErrorAction SilentlyContinue
}
