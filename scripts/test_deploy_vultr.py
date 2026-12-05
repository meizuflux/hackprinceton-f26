import importlib.util
import base64
import json
import io
from types import SimpleNamespace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deploy', Path(__file__).with_name('deploy-vultr.py'))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DeployTests(unittest.TestCase):
    def test_defaults_need_no_other_arguments(self):
        args = deploy.parser().parse_args([])
        self.assertEqual((args.region, args.plan, args.os_id, args.ssh_cidr, args.volume_size_gb),
                         ('ewr', 'vc2-2c-4gb', 2284, '0.0.0.0/0', 40))
        self.assertIsNone(args.domain)

    def test_api_pagination_obeys_vultr_page_limit(self):
        responses = [
            {'ssh_keys': [{'id': 'first'}], 'meta': {'links': {'next': 'next+cursor'}}},
            {'ssh_keys': [{'id': 'second'}], 'meta': {'links': {'next': ''}}},
        ]
        with patch.object(deploy, 'api', side_effect=responses) as api:
            self.assertEqual(list(deploy.list_api('/ssh-keys', 'ssh_keys')),
                             [{'id': 'first'}, {'id': 'second'}])
        self.assertEqual(api.call_args_list[0].args, ('GET', '/ssh-keys?per_page=500'))
        self.assertEqual(api.call_args_list[1].args, ('GET', '/ssh-keys?per_page=500&cursor=next%2Bcursor'))

    def test_state_does_not_store_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'deployment.json'
            state = deploy.DeploymentState(path)
            state.set(instance_id='instance-1', object_storage_id='storage-1')
            self.assertEqual(deploy.DeploymentState(path).data['instance_id'], 'instance-1')
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertNotIn('secret', path.read_text())

    def test_environment_quotes_and_rejects_multiline(self):
        with patch.dict('os.environ', {'ANTHROPIC_API_KEY': "a'$b"}, clear=True):
            self.assertIn(b"ANTHROPIC_API_KEY='a\\'$b'", deploy.env_content('maple.example.org'))
        with patch.dict('os.environ', {'ANTHROPIC_API_KEY': 'a\nb'}, clear=True):
            with self.assertRaises(ValueError):
                deploy.env_content('maple.example.org')

    def test_domain_validation(self):
        for domain in ('example.com', 'mapletrace.work'):
            self.assertTrue(deploy.valid_domain(domain))
        for domain in ('localhost', '127.0.0.1', 'https://example.com', '*.example.com', 'x.example.com\nmalicious'):
            self.assertFalse(deploy.valid_domain(domain))

    def test_upload_limit_leaves_multipart_headroom_in_proxy(self):
        with patch.dict('os.environ', {'MAPLETRACE_MAX_UPLOAD_MB': '120', 'MAPLETRACE_API_TOKEN': 'test-token'}, clear=True):
            config = deploy.env_content('maple.example.org')
        self.assertIn(b"MAPLETRACE_MAX_UPLOAD_MB='120'", config)
        self.assertIn(b"MAPLETRACE_PROXY_MAX_BODY='125MiB'", config)
        self.assertIn(b"MAPLETRACE_API_TOKEN='test-token'", config)
        with patch.dict('os.environ', {'MAPLETRACE_MAX_UPLOAD_MB': '-1'}, clear=True):
            with self.assertRaisesRegex(ValueError, 'positive integer'):
                deploy.env_content('maple.example.org')

    def test_wait_ignores_unspecified_address(self):
        responses = [{'instance': {'main_ip': '0.0.0.0', 'status': 'active'}},
                     {'instance': {'main_ip': '192.0.2.1', 'status': 'active'}}]
        with patch.object(deploy, 'api', side_effect=responses), patch.object(deploy.time, 'sleep'):
            self.assertEqual(deploy.wait_instance('abc', 30), '192.0.2.1')

    def test_existing_volume_attaches(self):
        args = deploy.parser().parse_args(['--volume-id', 'block-1'])
        responses = [
            {'instance': {'region': 'ewr'}},
            {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': ''}},
            {},
            {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': 'instance-1', 'mount_id': 'volume-123'}},
        ]
        with patch.object(deploy, 'api', side_effect=responses) as api, patch.object(deploy.time, 'sleep'):
            self.assertEqual(deploy.prepare_volume(args, 'instance-1'), ('block-1', 'volume-123', False))
            self.assertEqual(api.call_args_list[2].args, ('POST', '/blocks/block-1/attach', {'instance_id': 'instance-1', 'live': True}))

    def test_locked_instance_retries_volume_attachment(self):
        args = deploy.parser().parse_args(['--volume-id', 'block-1'])
        block = {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': ''}}
        ready = {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': 'instance-1', 'mount_id': 'volume-123'}}
        responses = [{'instance': {'region': 'ewr'}}, block,
                     deploy.VultrApiError(400, '{"error":"Server is currently locked","status":400}'),
                     block, {}, ready]
        with patch.object(deploy, 'api', side_effect=responses) as api, patch.object(deploy.time, 'sleep'):
            self.assertEqual(deploy.prepare_volume(args, 'instance-1'), ('block-1', 'volume-123', False))
            self.assertEqual(sum(call.args[0] == 'POST' for call in api.call_args_list), 2)

    def test_other_attachment_errors_are_not_retried(self):
        args = deploy.parser().parse_args(['--volume-id', 'block-1'])
        block = {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': ''}}
        responses = [{'instance': {'region': 'ewr'}}, block, deploy.VultrApiError(400, '{"error":"invalid volume"}')]
        with patch.object(deploy, 'api', side_effect=responses) as api:
            with self.assertRaises(deploy.VultrApiError):
                deploy.prepare_volume(args, 'instance-1')
            self.assertEqual(api.call_count, 3)

    def test_volume_attached_elsewhere_or_in_another_region_is_rejected(self):
        args = deploy.parser().parse_args(['--volume-id', 'block-1'])
        for block, message in (({'region': 'ewr', 'status': 'active', 'attached_to_instance': 'other'}, 'another instance'),
                               ({'region': 'lax', 'status': 'active'}, 'same region')):
            with patch.object(deploy, 'api', side_effect=[{'instance': {'region': 'ewr'}}, {'block': block}]):
                with self.assertRaisesRegex(ValueError, message):
                    deploy.prepare_volume(args, 'instance-1')

    def test_default_firewall_allows_ssh_everywhere(self):
        args = deploy.parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            state = deploy.DeploymentState(Path(directory) / 'state.json')
            responses = [{'firewall_group': {'id': 'fw'}}, {'firewall_rules': []}, {}, {}, {}, {}, {}, {}]
            with patch.object(deploy, 'api', side_effect=responses) as api:
                self.assertEqual(deploy.prepare_firewall(args, state), 'fw')
            rules = [call.args[2] for call in api.call_args_list[2:]]
            ssh = [rule for rule in rules if rule['port'] == '22']
            self.assertEqual([(rule['ip_type'], rule['subnet'], rule['subnet_size']) for rule in ssh],
                             [('v4', '0.0.0.0', 0), ('v6', '::', 0)])
            self.assertEqual(state.data['firewall_group_id'], 'fw')

    def test_creates_object_storage_bucket_and_recovers_keys(self):
        args = deploy.parser().parse_args([])
        responses = [
            {'clusters': [{'id': 1, 'region': 'ewr', 'deploy': 'yes'}]},
            {'tiers': [{'id': 2}]},
            {'object_storage': {'id': 'abc123'}},
            {'object_storage': {'status': 'active', 's3_hostname': 'ewr1.vultrobjects.com', 's3_access_key': 'key', 's3_secret_key': 'secret'}},
            {'buckets': []}, {},
        ]
        with tempfile.TemporaryDirectory() as directory:
            state = deploy.DeploymentState(Path(directory) / 'state.json')
            with patch.object(deploy, 'api', side_effect=responses) as api:
                bucket, config = deploy.prepare_object_storage(args, state)
            self.assertEqual(bucket, 'mapletrace-abc123')
            self.assertIn(b'endpoint = https://ewr1.vultrobjects.com', config)
            self.assertIn(b'provider = Other', config)
            self.assertEqual(api.call_args_list[-1].args, ('POST', '/object-storage/abc123/bucket', {'name': bucket}))
            self.assertNotIn('secret', json.dumps(state.data))

    def test_existing_subscription_is_reused(self):
        args = deploy.parser().parse_args(['--object-storage-id', 'abc123'])
        responses = [
            {'object_storage': {'status': 'active', 's3_hostname': 'ewr1.vultrobjects.com', 's3_access_key': 'key', 's3_secret_key': 'secret'}},
            {'buckets': [{'name': 'mapletrace-abc123'}]},
        ]
        with tempfile.TemporaryDirectory() as directory:
            state = deploy.DeploymentState(Path(directory) / 'state.json')
            with patch.object(deploy, 'api', side_effect=responses) as api:
                deploy.prepare_object_storage(args, state)
            self.assertEqual(api.call_count, 2)

    def test_default_deployment_records_ids_and_disables_ssh_passwords(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'state.json'
            args = deploy.parser().parse_args(['--state-file', str(path)])
            def ssh(args, state):
                args.identity_file = '/tmp/mapletrace-test-key'
                state.set(identity_file=args.identity_file, ssh_key_id='ssh-1')
                return 'ssh-1'
            archive = SimpleNamespace(stdout=io.BytesIO(b'archive'), returncode=0, wait=lambda: 0)
            with patch.dict('os.environ', {'VULTR_API_KEY': 'test-key'}, clear=True), \
                 patch.object(deploy.subprocess, 'check_output', side_effect=[b'', 'abc123\n']), \
                 patch.object(deploy.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                 patch.object(deploy.subprocess, 'Popen', return_value=archive), \
                 patch.object(deploy, 'prepare_ssh', side_effect=ssh), \
                 patch.object(deploy, 'prepare_firewall', return_value='fw-1'), \
                 patch.object(deploy, 'prepare_volume', return_value=('volume-1', 'mount-1', False)), \
                 patch.object(deploy, 'prepare_object_storage', return_value=('bucket', b'config')), \
                 patch.object(deploy, 'wait_instance', return_value='192.0.2.10'), \
                 patch.object(deploy, 'api', return_value={'instance': {'id': 'instance-1'}}) as api, \
                 patch.object(deploy, 'run') as run:
                deploy.deploy(args)
                state = deploy.DeploymentState(path).data
                self.assertEqual(state['instance_id'], 'instance-1')
                self.assertEqual(state['volume_id'], 'volume-1')
                self.assertEqual(state['domain'], 'mapletrace.work')
                self.assertEqual(api.call_args.args[1], '/instances')
                cloud_init = base64.b64decode(api.call_args.args[2]['user_data']).decode()
                self.assertIn('PasswordAuthentication no', cloud_init)
                self.assertIn('KbdInteractiveAuthentication no', cloud_init)
                self.assertTrue(any('mapletrace.work' in str(call) for call in run.call_args_list))
                backup_index = next(i for i, call in enumerate(run.call_args_list)
                                    if call.args[0][-1] == 'systemctl start mapletrace-backup.service')
                readiness = run.call_args_list[backup_index + 1].kwargs['input']
                self.assertLess(readiness.index(b'/api/health'), readiness.index(b'-X POST'))
                self.assertIn(b'/api/cases/kestrel-demo', readiness)

    def test_retry_marks_previously_created_volume_for_safe_initialization(self):
        args = deploy.parser().parse_args(['--volume-id', 'block-1'])
        responses = [{'instance': {'region': 'ewr'}}, {'block': {'region': 'ewr', 'status': 'active', 'attached_to_instance': 'instance-1', 'mount_id': 'volume-123'}}]
        with tempfile.TemporaryDirectory() as directory:
            state = deploy.DeploymentState(Path(directory) / 'state.json')
            state.set(created_volume_id='block-1')
            with patch.object(deploy, 'api', side_effect=responses):
                self.assertEqual(deploy.prepare_volume(args, 'instance-1', state), ('block-1', 'volume-123', True))

    def test_backup_config_rejects_insecure_endpoint(self):
        with self.assertRaisesRegex(ValueError, 'HTTPS'):
            deploy.backup_config('http://example.org', 'backup-bucket', 'key', 'secret')


class ApiPolicyConfigTests(unittest.TestCase):
    """The public deployment must not expose anonymous billed work (report finding 2)."""

    def setUp(self):
        self.compose = (Path(__file__).with_name('compose.vultr.yaml')).read_text()

    def test_public_compose_is_read_only(self):
        self.assertRegex(self.compose, r'MAPLETRACE_READ_ONLY:\s*\$\{MAPLETRACE_READ_ONLY:-1\}')
        self.assertRegex(self.compose, r'MAPLETRACE_ALLOW_UPLOADS:\s*\$\{MAPLETRACE_ALLOW_UPLOADS:-0\}')
        self.assertRegex(self.compose, r'MAPLETRACE_ALLOW_LIVE:\s*\$\{MAPLETRACE_ALLOW_LIVE:-0\}')
        self.assertRegex(self.compose, r'MAPLETRACE_TRUST_PROXY:\s*["\']1["\']')

    def test_local_compose_keeps_docs_uploads_and_live_work_enabled(self):
        local = (Path(__file__).parent.parent / 'compose.yaml').read_text()
        self.assertRegex(local, r'MAPLETRACE_READ_ONLY:\s*\$\{MAPLETRACE_READ_ONLY:-0\}')
        self.assertRegex(local, r'MAPLETRACE_ALLOW_UPLOADS:\s*\$\{MAPLETRACE_ALLOW_UPLOADS:-1\}')
        self.assertRegex(local, r'MAPLETRACE_ALLOW_LIVE:\s*\$\{MAPLETRACE_ALLOW_LIVE:-1\}')

    def test_public_compose_bounds_billed_and_storage_heavy_writes(self):
        for name, default in (('MAPLETRACE_CHAT_RATE_LIMIT_PER_MIN', 6),
                              ('MAPLETRACE_UPLOAD_RATE_LIMIT_PER_MIN', 10),
                              ('MAPLETRACE_DEMO_RATE_LIMIT_PER_MIN', 6)):
            with self.subTest(name=name):
                self.assertRegex(self.compose, rf'{name}:\s*\$\{{{name}:-{default}\}}')
        self.assertNotRegex(self.compose, r'MAPLETRACE_(CHAT|UPLOAD|DEMO)_RATE_LIMIT_PER_MIN:\s*["\']?0')

    def test_caddy_serves_scoped_security_headers(self):
        caddy = (Path(__file__).parent.parent / 'frontend' / 'Caddyfile').read_text()
        for header in ('X-Content-Type-Options nosniff', 'X-Frame-Options SAMEORIGIN',
                       'Referrer-Policy strict-origin-when-cross-origin',
                       'Permissions-Policy "camera=(), microphone=(), geolocation=()"',
                       'Strict-Transport-Security "max-age=31536000"'):
            with self.subTest(header=header):
                self.assertIn(header, caddy)
        # The page CSP must not apply to /api: the backend's own sandbox policy and PDF previews rely on it.
        self.assertIn('@frontend not path /api/*', caddy)
        self.assertIn('header @frontend {', caddy)
        self.assertIn("Content-Security-Policy \"default-src 'self'", caddy)
        self.assertIn("frame-ancestors 'none'", caddy)
        self.assertIn('style-src \'self\' \'unsafe-inline\' https://fonts.googleapis.com', caddy)
        self.assertIn('font-src \'self\' https://fonts.gstatic.com', caddy)
        self.assertNotIn('\n\theader {\n\t\tContent-Security-Policy', caddy, "CSP must stay scoped, not global")

    def test_deployment_env_accepts_the_policy_settings(self):
        for name in ('MAPLETRACE_READ_ONLY', 'MAPLETRACE_ALLOW_UPLOADS', 'MAPLETRACE_ALLOW_LIVE',
                     'MAPLETRACE_CHAT_RATE_LIMIT_PER_MIN', 'MAPLETRACE_UPLOAD_RATE_LIMIT_PER_MIN',
                     'MAPLETRACE_DEMO_RATE_LIMIT_PER_MIN'):
            with self.subTest(name=name):
                self.assertIn(name, deploy.BACKEND_ENV_KEYS)


if __name__ == '__main__':
    unittest.main()
