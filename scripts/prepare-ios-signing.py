"""Validate Codemagic-managed signing assets without creating or revoking them."""
import hashlib
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
from datetime import datetime, timezone


def signing_values(profile, identities, app_id, now):
    entitlements = profile.get('Entitlements', {})
    identifier = entitlements.get('application-identifier', '')
    teams = profile.get('TeamIdentifier', [])
    prefixes = profile.get('ApplicationIdentifierPrefix', teams)
    expires = profile.get('ExpirationDate')
    if not isinstance(expires, datetime):
        return None
    expires = expires.replace(tzinfo=timezone.utc) if expires.tzinfo is None else expires
    if (expires <= now or identifier not in {prefix + '.' + app_id for prefix in prefixes}
            or profile.get('ProvisionedDevices') is not None
            or profile.get('ProvisionsAllDevices')
            or entitlements.get('get-task-allow')
            or not entitlements.get('com.apple.developer.applesignin')):
        return None
    fingerprints = {hashlib.sha1(cert).hexdigest().upper() for cert in profile.get('DeveloperCertificates', [])}
    if not fingerprints.intersection(identities):
        return None
    if not teams or not profile.get('UUID') or not profile.get('Name'):
        return None
    values = {'TEAM_ID': teams[0], 'PROFILE_NAME': profile['Name'], 'PROFILE_UUID': profile['UUID']}
    if any(not isinstance(value, str) or '\n' in value or '\r' in value for value in values.values()):
        return None
    return values


def prepare():
    app_id = os.environ.get('APP_ID', 'com.bs7671.fieldtoolkit')
    output = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    identities = set(re.findall(r'^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"(?:Apple Distribution|iPhone Distribution)', output, re.MULTILINE))
    identities = {identity.upper() for identity in identities}
    if not identities:
        raise ValueError('No usable Apple Distribution identity/private key is installed. Upload a valid .p12 with its matching private key in Codemagic Team settings > codemagic.yaml settings > Code signing identities > iOS certificates.')
    candidates = []
    directory = Path.home() / 'Library/MobileDevice/Provisioning Profiles'
    for path in directory.glob('*.mobileprovision'):
        try:
            decoded = subprocess.check_output(['security', 'cms', '-D', '-i', str(path)], stderr=subprocess.DEVNULL)
            profile = plistlib.loads(decoded)
            values = signing_values(profile, identities, app_id, datetime.now(timezone.utc))
            if values:
                candidates.append((profile['ExpirationDate'], values))
        except (subprocess.CalledProcessError, ValueError, TypeError, plistlib.InvalidFileException):
            continue
    if not candidates:
        raise ValueError('No valid matching App Store profile was found. Upload an unexpired App Store profile for ' + app_id + ' with Sign in with Apple enabled and the installed distribution certificate selected, under Code signing identities > iOS provisioning profiles.')
    preferred_team = os.environ.get('IOS_SIGNING_TEAM_ID')
    if preferred_team:
        candidates = [candidate for candidate in candidates if candidate[1]['TEAM_ID'] == preferred_team]
    if not candidates or len({candidate[1]['TEAM_ID'] for candidate in candidates}) != 1:
        raise ValueError('Signing team is ambiguous or unavailable. Set IOS_SIGNING_TEAM_ID to the intended Apple team and upload its matching assets.')
    _, values = max(candidates, key=lambda candidate: (candidate[0], candidate[1]['PROFILE_UUID']))
    with open(os.environ['CM_ENV'], 'a', encoding='utf-8') as stream:
        for name, value in values.items():
            stream.write(f'{name}={value}\n')
    print('Reusing validated Codemagic signing assets for ' + app_id + '. No certificates or profiles were created or revoked.')


if __name__ == '__main__':
    try:
        prepare()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        print('Signing setup failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
