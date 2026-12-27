# Source-only prototype. Invoked only by the gated Windows release candidate.
$ErrorActionPreference = 'Stop'
$cert = $null
try {
    if ($env:COINY_SIGN_MODE -notin @('sign','inspect')) { throw 'Explicit signing mode required' }
    if ($env:COINY_SIGNER -notmatch '^[A-Fa-f0-9]{40}$') { throw 'Explicit certificate pin required' }
    if ($env:COINY_SIGN_MODE -eq 'sign') {
        $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
            $env:COINY_PFX, $env:COINY_PFX_PASS,
            [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet
        )
        if (!$cert.HasPrivateKey -or $cert.Thumbprint -ne $env:COINY_SIGNER) {
            throw 'Configured certificate mismatch'
        }
        $null = Set-AuthenticodeSignature -LiteralPath $env:COINY_SIGN_PE -Certificate $cert -HashAlgorithm SHA256 `
            -IncludeChain NotRoot -TimestampServer 'http://timestamp.digicert.com' -ErrorAction Stop
    }
    $sig = Get-AuthenticodeSignature -LiteralPath $env:COINY_SIGN_PE -ErrorAction Stop
    if ($null -eq $sig.TimeStamperCertificate) { throw 'Required Authenticode timestamp missing' }
    [pscustomobject]@{
        status = [string]$sig.Status
        signerThumbprint = [string]$sig.SignerCertificate.Thumbprint
    } | ConvertTo-Json -Compress
}
catch {
    # Never echo credential values or raw exceptions about the certificate.
    [Console]::Error.WriteLine('Authenticode signing or verification failed')
    exit 1
}
finally {
    if ($null -ne $cert) { $cert.Dispose() }
}
