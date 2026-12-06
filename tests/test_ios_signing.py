from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import os
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('signing', Path(__file__).resolve().parents[1] / 'scripts/prepare-ios-signing.py')
signing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signing)
APP = 'com.bs7671.fieldtoolkit'
CERT = b'example certificate bytes, not a real signing credential'
IDENTITY = hashlib.sha1(CERT).hexdigest().upper()
NOW = datetime.now(timezone.utc)


def profile():
    return {
        'UUID': 'example-profile', 'Name': 'Example App Store profile',
        'TeamIdentifier': ['EXAMPLE123'], 'DeveloperCertificates': [CERT],
        'ExpirationDate': (NOW + timedelta(days=20)).replace(tzinfo=None),
        'Entitlements': {'application-identifier': 'EXAMPLE123.' + APP,
                         'get-task-allow': False,
                         'com.apple.developer.applesignin': ['Default']},
    }


class SigningTests(unittest.TestCase):
    def test_reuses_matching_profile_and_private_key_identity(self):
        self.assertEqual(signing.signing_values(profile(), {IDENTITY}, APP, NOW)['TEAM_ID'], 'EXAMPLE123')

    def test_missing_private_key_identity_is_rejected(self):
        self.assertIsNone(signing.signing_values(profile(), set(), APP, NOW))

    def test_expired_profile_is_rejected(self):
        data = profile(); data['ExpirationDate'] = NOW - timedelta(seconds=1)
        self.assertIsNone(signing.signing_values(data, {IDENTITY}, APP, NOW))

    def test_wrong_app_or_wildcard_is_rejected(self):
        for app in ['another.app', '*', 'other.' + APP]:
            data = profile(); data['Entitlements']['application-identifier'] = 'EXAMPLE123.' + app
            self.assertIsNone(signing.signing_values(data, {IDENTITY}, APP, NOW))

    def test_development_ad_hoc_and_enterprise_profiles_are_rejected(self):
        variants = [profile(), profile(), profile()]
        variants[0]['Entitlements']['get-task-allow'] = True
        variants[1]['ProvisionedDevices'] = ['example-device']
        variants[2]['ProvisionsAllDevices'] = True
        for data in variants:
            self.assertIsNone(signing.signing_values(data, {IDENTITY}, APP, NOW))

    def test_missing_apple_sign_in_is_rejected(self):
        data = profile(); del data['Entitlements']['com.apple.developer.applesignin']
        self.assertIsNone(signing.signing_values(data, {IDENTITY}, APP, NOW))

    def test_env_line_injection_is_rejected(self):
        data = profile(); data['Name'] = 'Example\nUNEXPECTED=value'
        self.assertIsNone(signing.signing_values(data, {IDENTITY}, APP, NOW))

    def test_preparation_writes_existing_profile_values_without_network_or_certificate_creation(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            profiles = home / 'Library/MobileDevice/Provisioning Profiles'
            profiles.mkdir(parents=True)
            (profiles / 'example.mobileprovision').touch()
            environment = home / 'build.env'
            def run(command, **kwargs):
                if command == ['security', 'find-identity', '-v', '-p', 'codesigning']:
                    return f'  1) {IDENTITY} "Apple Distribution: Example (EXAMPLE123)"\n'
                self.assertEqual(command[:4], ['security', 'cms', '-D', '-i'])
                return plistlib.dumps(profile())
            with patch.object(signing.Path, 'home', return_value=home), patch.dict(os.environ, {'APP_ID': APP, 'CM_ENV': str(environment)}, clear=True), patch.object(signing.subprocess, 'check_output', side_effect=run):
                signing.prepare()
            self.assertEqual(environment.read_text(), 'TEAM_ID=EXAMPLE123\nPROFILE_NAME=Example App Store profile\nPROFILE_UUID=example-profile\n')

    def test_missing_identity_fails_before_profile_selection(self):
        with patch.object(signing.subprocess, 'check_output', return_value='0 valid identities found'):
            with self.assertRaisesRegex(ValueError, 'private key'):
                signing.prepare()

    def test_workflow_uses_managed_assets_not_per_build_certificate_requests(self):
        yaml = (Path(__file__).resolve().parents[1] / 'codemagic.yaml').read_text()
        self.assertIn('distribution_type: app_store', yaml)
        self.assertIn('bundle_identifier: ' + APP, yaml)
        self.assertIn('python3 scripts/prepare-ios-signing.py', yaml)
        self.assertNotIn('openssl genrsa', yaml)
        self.assertNotIn('/v1/certificates', yaml)
        self.assertNotIn('requests.delete', yaml)
        self.assertNotIn('keychain initialize', yaml)


if __name__ == '__main__':
    unittest.main()
