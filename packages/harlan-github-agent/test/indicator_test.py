import importlib.machinery
import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch


def load_indicator():
    path = Path(__file__).parents[1] / 'bin/harlan-github-agent-indicator'
    loader = importlib.machinery.SourceFileLoader('harlan_github_agent_indicator', str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


indicator = load_indicator()


def load_runner_indicator():
    path = Path(__file__).parents[1] / 'bin/harlan-github-runner-indicator'
    loader = importlib.machinery.SourceFileLoader('harlan_github_runner_indicator', str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


runner_indicator = load_runner_indicator()


def load_watch():
    path = Path(__file__).parents[1] / 'bin/harlan-github-agent-watch'
    loader = importlib.machinery.SourceFileLoader('harlan_github_agent_watch', str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


watch = load_watch()


class StubIndicator:
    def __init__(self):
        self.menus = []

    def set_menu(self, menu):
        self.menus.append(menu)


def menu_labels(menu):
    return [child.get_label() for child in menu.get_children()]


def selection_dashboard(selection, provider):
    return {
        'agentSelection': selection,
        'agentProfile': {'provider': provider},
        'agentProviderOrder': ['opencode', 'codex'],
        'agentModels': {
            'codex': ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
            'opencode': ['zai-coding-plan/glm-5.3-flash'],
        },
        'reasoningEfforts': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    }


class RunnerActivityTest(unittest.TestCase):
    def test_reads_shared_jobs_without_a_github_request(self):
        host = {'name': 'Desktop', 'dockerHost': 'unix:///var/run/docker.sock'}
        job = {'id': 9, '_tag': 'Queued', 'repository': 'harlan-zw/example', 'workflow': 'Code', 'name': 'test', 'url': 'https://github.com/job/9'}
        def run(command, **_kwargs):
            self.assertEqual(command[0], 'cat')
            return subprocess.CompletedProcess(command, 0, json.dumps({'workflowJobs': [{'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 1000000, 'jobs': [job]}]}))
        self.assertEqual(runner_indicator.request_workflow_jobs([host], run=run, now=1000), [job])

    def test_prefers_the_latest_complete_repository_observation(self):
        hosts = [{'name': name, 'dockerHost': 'unix:///var/run/docker.sock'} for name in ('Hogwild', 'Desktop')]
        job = {'id': 9, '_tag': 'Running', 'repository': 'harlan-zw/example', 'workflow': 'Code', 'name': 'test', 'url': 'https://github.com/job/9'}
        snapshots = iter([
            {'workflowJobs': [{'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 999000, 'jobs': [job]}]},
            {'workflowJobs': [{'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 1000000, 'jobs': []}]},
        ])
        def run(command, **_kwargs):
            return subprocess.CompletedProcess(command, 0, json.dumps(next(snapshots)))
        self.assertEqual(runner_indicator.request_workflow_jobs(hosts, run=run, now=1000), [])

    def test_preserves_jobs_when_the_other_host_is_unavailable(self):
        hosts = [{'name': name, 'dockerHost': 'unix:///var/run/docker.sock'} for name in ('Hogwild', 'Desktop')]
        job = {'id': 9, '_tag': 'Running', 'repository': 'harlan-zw/example', 'workflow': 'Code', 'name': 'test', 'url': 'https://github.com/job/9'}
        calls = []
        errors = []
        def run(command, **_kwargs):
            calls.append(command)
            if len(calls) == 1:
                raise subprocess.CalledProcessError(1, command)
            return subprocess.CompletedProcess(command, 0, json.dumps({'workflowJobs': [{'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 1000000, 'jobs': [job]}]}))
        self.assertEqual(runner_indicator.request_workflow_jobs(hosts, errors.append, run, 1000), [job])
        self.assertEqual(len(errors), 1)

    def test_reports_stale_and_invalid_observations_without_fetching_github(self):
        host = {'name': 'Desktop', 'dockerHost': 'unix:///var/run/docker.sock'}
        for observation in (
            {'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 1, 'jobs': []},
            {'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': True, 'jobs': []},
            {'_tag': 'Available', 'repository': 'harlan-zw/example', 'observedAt': 1000000, 'jobs': [{'id': 9, '_tag': 'Running', 'repository': 'harlan-zw/example', 'name': 'test', 'workflow': 'Code', 'url': 'file:///etc/passwd'}]},
            {'_tag': 'Unavailable', 'repository': 'harlan-zw/example', 'reason': 'Runner demand is unavailable.'},
        ):
            errors = []
            def run(command, **_kwargs):
                self.assertEqual(command[0], 'cat')
                return subprocess.CompletedProcess(command, 0, json.dumps({'workflowJobs': [observation]}))
            self.assertEqual(runner_indicator.request_workflow_jobs([host], errors.append, run, 1000), [])
            self.assertEqual(len(errors), 1)

    def test_reads_remote_shared_jobs_with_the_configured_host_identity(self):
        host = runner_indicator.parse_runner_hosts('Hogwild=ssh://hogwild-admin|system:hogwild-github-runner.service')[0]
        def run(command, **_kwargs):
            self.assertEqual(command, ['ssh', 'hogwild-admin', 'sudo', '-n', 'cat', '--', '/run/github-runner/harlan-desktop-github-runner/status.json'])
            return subprocess.CompletedProcess(command, 0, json.dumps({'workflowJobs': []}))
        self.assertEqual(runner_indicator.request_workflow_jobs([host], run=run), [])

    def test_polls_a_status_host_without_the_admin_identity(self):
        host = runner_indicator.parse_runner_hosts(
            'Hogwild=ssh://hogwild-admin|system:hogwild-github-runner.service|status:hogwild-status',
        )[0]
        self.assertEqual(host['statusHost'], 'hogwild-status')
        snapshot = {
            'updatedAt': 1_000_000,
            'workflowJobs': [],
            'runners': [
                {'name': 'harlan-desktop-example-ci-1', 'pool': 'example-ci', 'repository': 'harlan-zw/example', 'activity': 'Idle'},
                {'name': 'harlan-desktop-example-ci-2', 'pool': 'example-ci', 'repository': 'harlan-zw/example', 'activity': 'Running', 'job': 'lint'},
            ],
        }
        commands = []

        def run(command, **_options):
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, json.dumps(snapshot), '')

        with patch.object(runner_indicator.subprocess, 'run', side_effect=run), \
                patch.object(runner_indicator.time, 'time', return_value=1_010):
            result = runner_indicator.request_runner_host(host)
        self.assertEqual(runner_indicator.request_workflow_jobs([host], run=run), [])
        self.assertTrue(commands)
        self.assertTrue(all(command == ['ssh', '-o', 'BatchMode=yes', 'hogwild-status'] for command in commands), commands)
        self.assertEqual(result['control']['status'], 'active')
        self.assertEqual([
            (runner['Names'], runner['Activity'], runner['RunnerLabels']['com.harlanzw.desktop-runner.repository'])
            for runner in result['runners']
        ], [
            ('harlan-desktop-example-ci-1', {'_tag': 'Idle'}, 'harlan-zw/example'),
            ('harlan-desktop-example-ci-2', {'_tag': 'Running', 'job': 'lint'}, 'harlan-zw/example'),
        ])

    def test_reports_a_stale_status_host_as_unavailable(self):
        host = runner_indicator.parse_runner_hosts('Hogwild=ssh://hogwild-admin|system:hogwild-github-runner.service|status:hogwild-status')[0]

        def run(command, **_options):
            return subprocess.CompletedProcess(command, 0, json.dumps({'updatedAt': 1_000_000, 'runners': []}), '')

        with patch.object(runner_indicator.time, 'time', return_value=1_120):
            control = runner_indicator.request_host_control(host, run)
        self.assertEqual(control['status'], 'unavailable')

    def test_changes_capacity_through_the_admin_host_only_on_request(self):
        host = runner_indicator.parse_runner_hosts('Hogwild=ssh://hogwild-admin|system:hogwild-github-runner.service|status:hogwild-status')[0]
        commands = []

        def run(command, **_options):
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, '', '')

        runner_indicator.set_host_accepting_jobs(host, False, run)
        self.assertEqual(commands, [['ssh', 'hogwild-admin', 'sudo', '-n', 'systemctl', 'stop', '--no-block', 'hogwild-github-runner.service']])

    def test_rejects_an_unsafe_status_host(self):
        with self.assertRaises(ValueError):
            runner_indicator.parse_runner_hosts('Hogwild=ssh://hogwild-admin|status:-oProxyCommand=evil')

    def test_parses_named_runner_hosts_for_future_balancing(self):
        self.assertEqual(runner_indicator.parse_runner_hosts(
            'Hogwild=ssh://hogwild|system:hogwild-github-runner.service,'
            'Desktop=unix:///var/run/docker.sock|user:harlan-desktop-github-runner.service',
        ), [
            {
                'name': 'Hogwild',
                'dockerHost': 'ssh://hogwild',
                'control': {'scope': 'system', 'unit': 'hogwild-github-runner.service'},
            },
            {
                'name': 'Desktop',
                'dockerHost': 'unix:///var/run/docker.sock',
                'control': {'scope': 'user', 'unit': 'harlan-desktop-github-runner.service'},
            },
        ])

    def test_keeps_runner_hosts_independent_when_one_is_unavailable(self):
        def run(command, **_options):
            docker_host = command[command.index('--host') + 1]
            if docker_host == 'unix:///var/run/docker.sock':
                raise RuntimeError('Desktop Docker is unavailable')
            if 'ps' in command:
                return subprocess.CompletedProcess(command, 0, stdout=(
                    '{"ID":"runner-1","State":"running","Status":"Up 10 minutes",'
                    '"Labels":"com.harlanzw.desktop-runner.repository=harlan-zw/example"}\n'
                ), stderr='')
            return subprocess.CompletedProcess(
                command,
                0,
                stdout='2026-08-26T09:47:07Z: Listening for Jobs\n',
                stderr='',
            )

        hosts = runner_indicator.parse_runner_hosts(
            'Hogwild=ssh://hogwild,Desktop=unix:///var/run/docker.sock',
        )
        with patch.object(runner_indicator.subprocess, 'run', side_effect=run):
            result = runner_indicator.request_runner_hosts(hosts)

        self.assertEqual(result, [
            {
                '_tag': 'Available',
                'name': 'Hogwild',
                'runners': [{
                    'ID': 'runner-1',
                    'State': 'running',
                    'Status': 'Up 10 minutes',
                    'Labels': 'com.harlanzw.desktop-runner.repository=harlan-zw/example',
                    'Activity': {'_tag': 'Idle'},
                    'RunnerLabels': {'com.harlanzw.desktop-runner.repository': 'harlan-zw/example'},
                    'Host': 'Hogwild',
                }],
            },
            {
                '_tag': 'Unavailable',
                'name': 'Desktop',
                'message': 'Desktop Docker is unavailable',
            },
        ])

    def test_ignores_a_runner_that_disappears_between_list_and_logs(self):
        def run(command, **_options):
            if 'ps' in command:
                return subprocess.CompletedProcess(command, 0, stdout=(
                    '{"ID":"gone","State":"running","Status":"Up 2 seconds",'
                    '"Labels":"com.harlanzw.desktop-runner.repository=harlan-zw/example"}\n'
                ), stderr='')
            return subprocess.CompletedProcess(
                command,
                1,
                stdout='',
                stderr='Error response from daemon: No such container: gone',
            )

        host = runner_indicator.parse_runner_hosts('Hogwild=ssh://hogwild')[0]

        self.assertEqual(runner_indicator.request_runners(host, run), [])

    def test_keeps_last_known_runner_state_during_a_short_host_failure(self):
        previous = {'_tag': 'Available', 'hosts': [{
            '_tag': 'Available',
            'name': 'Hogwild',
            'observedAt': 100.0,
            'runners': [{'Activity': {'_tag': 'Idle'}}],
        }]}
        current = {'_tag': 'Available', 'hosts': [{
            '_tag': 'Unavailable',
            'name': 'Hogwild',
            'message': 'SSH connection reset',
        }]}

        merged = runner_indicator.merge_runner_source(previous, current, 118.9)

        self.assertEqual(merged['hosts'][0]['runners'], [{'Activity': {'_tag': 'Idle'}}])
        self.assertEqual(merged['hosts'][0]['stale'], {
            'message': 'SSH connection reset',
            'observedAt': 100.0,
        })
        self.assertEqual(
            runner_indicator.runner_host_status_label(merged['hosts'][0], 118.9),
            '🟠 Hogwild · last known status 18s old · 1 self-hosted runner · 1 idle',
        )

    def test_reports_idle_runner(self):
        self.assertEqual(runner_indicator.runner_activity(
            {'State': 'running', 'Status': 'Up 10 minutes'},
            "2026-08-13T15:43:11Z: Listening for Jobs\n",
        ), {'_tag': 'Idle'})

    def test_reports_current_job(self):
        self.assertEqual(runner_indicator.runner_activity(
            {'State': 'running', 'Status': 'Up 10 minutes'},
            "Listening for Jobs\n2026-08-13T15:50:00Z: Running job: deploy production\n",
        ), {'_tag': 'Running', 'job': 'deploy production'})

    def test_reports_offline_runner(self):
        self.assertEqual(runner_indicator.runner_activity(
            {'State': 'exited', 'Status': 'Exited (1) 2 minutes ago'},
            '',
        ), {'_tag': 'Offline', 'detail': 'Exited (1) 2 minutes ago'})

    def test_summarises_runner_capacity_as_github_actions(self):
        runners = [
            {'Activity': {'_tag': 'Running'}},
            {'Activity': {'_tag': 'Idle'}},
        ]

        self.assertEqual(
            runner_indicator.github_actions_status_label(runners, None),
            '🟢 2 self-hosted runners · 1 running · 1 idle',
        )

    def test_summarises_each_host_separately(self):
        host = {
            '_tag': 'Available',
            'name': 'Hogwild',
            'runners': [
                {'Activity': {'_tag': 'Running'}},
                {'Activity': {'_tag': 'Idle'}},
            ],
        }

        self.assertEqual(
            runner_indicator.runner_host_status_label(host),
            '🟢 Hogwild · 2 self-hosted runners · 1 running · 1 idle',
        )

    def test_appends_the_failure_message_to_an_unavailable_runner_host(self):
        self.assertEqual(
            runner_indicator.runner_host_status_label({
                '_tag': 'Unavailable',
                'name': 'Hogwild',
                'message': 'ssh://hogwild refused',
            }),
            '🔴 Hogwild · unavailable · ssh://hogwild refused',
        )

    def test_reports_runner_discovery_failure(self):
        def unavailable():
            raise RuntimeError('Docker is unavailable')

        source = runner_indicator.read_runner_source(unavailable)

        self.assertEqual(source, {
            '_tag': 'Unavailable',
            'message': 'Docker is unavailable',
        })

    def test_stops_a_remote_runner_service_without_waiting_for_jobs(self):
        commands = []
        host = runner_indicator.parse_runner_hosts(
            'Hogwild=ssh://hogwild|system:hogwild-github-runner.service',
        )[0]

        runner_indicator.set_host_accepting_jobs(
            host,
            False,
            lambda command, **_options: commands.append(command),
        )

        self.assertEqual(commands, [[
            'ssh',
            'hogwild',
            'sudo',
            '-n',
            'systemctl',
            'stop',
            '--no-block',
            'hogwild-github-runner.service',
        ]])


class IndicatorDisplayTest(unittest.TestCase):
    def test_shows_every_provider_limit_from_the_dashboard(self):
        now = datetime(2026, 8, 28, tzinfo=timezone.utc).timestamp()
        dashboard = {'providerCapacities': [
            {
                'provider': 'codex',
                'reservePercent': 20,
                'capacity': {'_tag': 'Available', 'usedPercent': 86, 'resetsAt': '2026-08-29T00:00:00.000Z'},
            },
            {
                'provider': 'opencode',
                'reservePercent': 50,
                'capacity': {'_tag': 'Available', 'usedPercent': 12, 'resetsAt': '2026-08-28T02:00:00.000Z'},
            },
        ]}

        self.assertEqual(indicator.provider_capacity_labels(dashboard, now), [
            'Weekly Codex limit · 14% left · 20% Reserve reached · resets in 1d 0h',
            'opencode · 88% left · 50% Reserve · resets in 2h 0m',
        ])

    def test_uses_minimal_coloured_state_markers(self):
        self.assertEqual(indicator.queue_state({'state': {'_tag': 'Active'}}), '🟢 Running')
        self.assertEqual(indicator.queue_state({'state': {'_tag': 'AwaitingApproval'}}), '🟠 Approval needed')
        self.assertEqual(indicator.queue_state({'state': {'_tag': 'ActionRequired'}}), '🔴 Action required')
        self.assertEqual(indicator.queue_state({'state': {'_tag': 'Queued'}}), '🔵 Queued')
        self.assertEqual(indicator.queue_state({'state': {'_tag': 'Pending'}}), '🟡 Pending')

    def test_marks_runner_activity_without_replacing_detail(self):
        runner = {
            'Names': 'runner-1',
            'RunnerLabels': {'com.harlanzw.desktop-runner.repository': 'harlan-zw/example'},
            'Activity': {'_tag': 'Running', 'job': 'deploy production'},
        }

        self.assertEqual(
            runner_indicator.runner_label(runner),
            '🟢 Running · deploy production · harlan-zw/example · runner-1',
        )

    def test_reads_the_agent_profile_the_dashboard_sends(self):
        dashboard = {
            'agentProfile': {
                'provider': 'opencode',
                'roles': {'adversarial_review': {'model': 'opencode-go/deepseek-v4-flash', 'reasoningEffort': 'high'}},
            },
        }

        self.assertEqual(indicator.active_provider(dashboard), 'opencode')
        self.assertEqual(
            indicator.agent_provider_label(dashboard),
            'Agent provider · opencode · opencode-go/deepseek-v4-flash · high',
        )

    def test_labels_active_agents_with_their_role(self):
        agent = {
            'role': 'issue_triage',
            'progress': {'percent': 57, 'label': 'Checking issue context'},
            'activity': [],
            'repository': 'harlan-zw/example',
            'itemNumber': 12,
        }

        self.assertEqual(
            indicator.active_agent_label(agent),
            '🟢 Issue triage · harlan-zw/example #12',
        )

    def test_labels_active_agents_with_the_percentage_the_agent_reported(self):
        agent = {
            'role': 'issue_triage',
            'progress': {'percent': 70, 'label': 'Running tests and checks'},
            'activity': [{
                '_tag': 'Progress',
                'at': '2026-08-14T00:00:00.000Z',
                'percent': 25,
                'text': 'next-step (waitlist flow read).',
            }],
            'repository': 'harlan-zw/example',
            'itemNumber': 12,
        }

        self.assertEqual(
            indicator.active_agent_label(agent),
            '🟢 Issue triage · 25% · harlan-zw/example #12',
        )
        self.assertEqual(
            indicator.active_agent_activity_label(agent),
            '25% · next-step (waitlist flow read).',
        )

    def test_reads_live_activity_without_inventing_completion(self):
        agent = {
            'activity': [{
                '_tag': 'Command',
                'at': '2026-08-14T00:00:00.000Z',
                'command': 'pnpm test',
                'output': '',
                'exitCode': None,
            }],
            'progress': {'percent': 70, 'label': 'Running tests and checks'},
        }

        self.assertEqual(indicator.active_agent_activity_label(agent), 'Running pnpm test')

    def test_agent_submenu_shows_phase_and_live_activity(self):
        agent = {
            '_tag': 'ActiveAgent',
            'role': 'issue_triage',
            'repository': 'harlan-zw/example',
            'itemNumber': 12,
            'subjectKind': 'issue',
            'subjectUrl': 'https://github.com/harlan-zw/example/issues/12',
            'session': {'_tag': 'Connected', 'id': 'session-1'},
            'progress': {'percent': 70, 'label': 'Running tests and checks'},
            'activity': [{
                '_tag': 'Command',
                'at': '2026-08-14T00:00:00.000Z',
                'command': 'pnpm test',
                'output': '',
                'exitCode': None,
            }],
        }
        sources = {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'agents': [agent],
            'queue': [],
            'incidents': [],
        }}}
        stub = StubIndicator()

        indicator.build_menu(
            stub,
            sources,
            None,
            lambda: None,
            lambda *_args: None,
            lambda *_args: None,
        )

        active = next(
            item for item in stub.menus[0].get_children()
            if item.get_label().startswith('🟢 Issue triage') and item.get_submenu() is not None
        )
        labels = menu_labels(active.get_submenu())
        self.assertEqual(labels[:2], ['Running tests and checks', 'Running pnpm test'])

    def test_system_pane_shows_a_running_routine_and_its_live_activity(self):
        run = {
            'id': 'routine-run-1',
            'repository': 'harlan-zw/example',
            'name': 'sentry-checkin',
            'state': {'_tag': 'Running'},
            'progress': {'percent': 55, 'label': 'Checking the repository'},
            'activity': [{
                '_tag': 'Reasoning',
                'at': '2026-08-14T00:00:00.000Z',
                'text': 'Reading Sentry issues.',
            }],
        }
        sources = {
            'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {
                'status': 'ready',
                'agentControl': {'_tag': 'Running'},
                'agents': [],
                'routineRuns': [run],
                'queue': [],
                'incidents': [],
            }},
        }
        stub = StubIndicator()

        indicator.build_menu(
            stub,
            sources,
            None,
            lambda: None,
            lambda *_args: None,
            lambda *_args: None,
        )

        routine = next(
            item for item in stub.menus[0].get_children()
            if item.get_label().startswith('🟢 Routine')
        )
        self.assertEqual(
            menu_labels(routine.get_submenu()),
            ['Checking the repository', 'Watch logs', 'Reading Sentry issues.', 'Open repository'],
        )
        self.assertIn('🟢 1 agent running · Queue empty', menu_labels(stub.menus[0]))

    def test_uses_canonical_labels_for_every_agent_role(self):
        labels = {
            'adversarial_review': 'Adversarial review',
            'baseline_repair': 'Baseline repair',
            'conflict_resolution': 'Conflict resolution',
            'issue_triage': 'Issue triage',
            'issue_work': 'Issue work',
            'review_fix': 'Repair',
        }

        for role, label in labels.items():
            with self.subTest(role=role):
                self.assertEqual(indicator.agent_role_label({'role': role}), label)

    def test_exposes_pause_and_resume_for_agent_control_state(self):
        self.assertEqual(indicator.agent_control_action({'_tag': 'Running'}), ('⏸ Pause agents', 'pause'))
        self.assertEqual(
            indicator.agent_control_action({'_tag': 'Paused', 'pausedAt': '2026-08-14T00:00:00.000Z'}),
            ('▶ Resume agents', 'resume'),
        )

    def test_requests_pause_only_from_the_submenu_action(self):
        stub = StubIndicator()
        actions = []
        indicator.build_menu(
            stub,
            {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {'agentControl': {'_tag': 'Running'}}}},
            None,
            lambda: None,
            actions.append,
            lambda *_args: None,
        )
        pause = next(item for item in stub.menus[0].get_children() if item.get_label() == '⏸ Pause agents')
        pause.emit('activate')
        self.assertEqual(actions, [])
        pause.get_submenu().get_children()[0].emit('activate')
        self.assertEqual(actions, ['pause'])

    def test_selection_mode_label(self):
        self.assertIsNone(indicator.selection_mode_label({'selectionMode': 'auto'}))
        self.assertIn('Manual selection', indicator.selection_mode_label({'selectionMode': 'manual'}))

    def test_summarises_loading_running_paused_and_unavailable_states(self):
        self.assertEqual(indicator.indicator_summary(None, [], None), ('🟡', 'Loading Harlan GitHub Agent'))
        self.assertEqual(
            indicator.indicator_summary({'agentControl': {'_tag': 'Running'}, 'queue': []}, [{}], None),
            ('🟢 1', '1 agent running · Queue empty'),
        )
        self.assertEqual(
            indicator.indicator_summary({'agentControl': {'_tag': 'Paused'}, 'queue': [{}, {}]}, [], None),
            ('🟡', 'Agents paused · 2 in Queue'),
        )
        self.assertEqual(indicator.indicator_summary(None, [], 'Connection refused'), ('🔴', 'Harlan GitHub Agent unavailable'))

    def test_keeps_runner_counts_out_of_the_agent_summary(self):
        _, title = indicator.indicator_summary(
            {'agentControl': {'_tag': 'Running'}, 'queue': [{}]},
            [],
            None,
        )

        self.assertEqual(title, '0 agents running · 1 in Queue')
        self.assertNotIn('runner', title)

    def test_raises_action_required_for_an_exhausted_incident(self):
        dashboard = {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'incidents': [{
                'recovery': {'_tag': 'Exhausted'},
                'severity': 'error',
            }],
        }

        self.assertEqual(
            indicator.indicator_summary(dashboard, [], None),
            ('🔴', 'Harlan GitHub Agent · Action required'),
        )
        self.assertEqual(
            indicator.harlan_github_agent_status_label(dashboard, [], None),
            '🔴 Action required · Queue empty',
        )

    def test_reports_a_reached_reserve_as_normal_system_state(self):
        dashboard = {
            'status': 'ready',
            'agentStart': {'_tag': 'ReserveReached'},
            'agentControl': {'_tag': 'Running'},
            'queue': [{}, {}],
            'incidents': [],
        }

        self.assertEqual(indicator.dashboard_attention(dashboard), {'_tag': 'ReserveReached'})
        self.assertEqual(indicator.indicator_summary(dashboard, [], None), ('🟡', 'Reserve reached · 2 in Queue'))

    def test_treats_an_all_unavailable_host_list_as_an_error_state(self):
        source = runner_indicator.read_runner_source(
            lambda: [{'_tag': 'Unavailable', 'name': 'Hogwild', 'message': 'ssh://hogwild refused'}],
        )
        stub = StubIndicator()

        runner_indicator.build_menu(
            stub,
            source,
            {'_tag': 'Available', 'jobs': []},
            None,
            lambda: None,
            lambda *_args: None,
        )
        labels = menu_labels(stub.menus[0])

        self.assertIn('🔴 Status unavailable', labels)
        self.assertNotIn('⚪ No self-hosted runners found', labels)
        self.assertIn('🔴 Hogwild · unavailable · ssh://hogwild refused', labels)

    def test_shows_queued_jobs_and_runner_server_control(self):
        source = {'_tag': 'Available', 'hosts': [{
            '_tag': 'Available',
            'name': 'Hogwild',
            'runners': [],
            'control': {
                'configuration': {'scope': 'system', 'unit': 'hogwild-github-runner.service'},
                'status': 'active',
            },
        }]}
        jobs = {'_tag': 'Available', 'jobs': [{
            '_tag': 'Queued',
            'repository': 'harlan-zw/example',
            'workflow': 'Code',
            'name': 'test',
            'url': 'https://github.com/job/1',
        }]}
        stub = StubIndicator()

        runner_indicator.build_menu(
            stub,
            source,
            jobs,
            None,
            lambda: None,
            lambda *_args: None,
        )

        menu = stub.menus[0]
        self.assertIn('Queued jobs · 1', menu_labels(menu))
        host = next(item for item in menu.get_children() if item.get_label().startswith('⚪ Hogwild'))
        self.assertIn('Stop accepting new jobs…', menu_labels(host.get_submenu()))

    def test_offers_every_agent_slot_count_the_controller_allows(self):
        dashboard = {
            'hostCapacity': {'localActive': 1, 'localMaximum': 2, 'desktopActive': 0, 'desktopMaximum': 1, 'desktopAvailable': True},
            'agentSlots': {'hogwildCeiling': 4, 'hogwildMemoryMaximum': 2, 'desktopCeiling': 2, 'memoryPerAgentGiB': 8},
        }

        hogwild = indicator.agent_slot_choices(dashboard, 'hogwild')
        desktop = indicator.agent_slot_choices(dashboard, 'desktop')

        self.assertEqual([entry['label'] for entry in hogwild if entry['_tag'] == 'Choice'], ['0', '1', '2', '3', '4'])
        self.assertEqual([entry['label'] for entry in hogwild if entry.get('selected')], ['2'])
        self.assertEqual([entry['label'] for entry in desktop if entry['_tag'] == 'Choice'], ['0', '1', '2'])
        self.assertEqual([entry['label'] for entry in desktop if entry.get('selected')], ['1'])

    def test_offers_no_agent_slot_count_before_the_controller_reports_one(self):
        self.assertEqual(indicator.agent_slot_choices({}, 'hogwild'), [])
        self.assertEqual(indicator.agent_slot_choices(None, 'desktop'), [])

    def test_sets_one_agent_slot_count_from_the_host_submenu(self):
        sources = {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'agents': [],
            'queue': [],
            'incidents': [],
            'hostTasks': [{'taskId': 'task-1', 'host': 'hogwild'}],
            'hostCapacity': {'localActive': 1, 'localMaximum': 2, 'desktopActive': 0, 'desktopMaximum': 1, 'desktopAvailable': True},
            'agentSlots': {'hogwildCeiling': 4, 'hogwildMemoryMaximum': 2, 'desktopCeiling': 2, 'memoryPerAgentGiB': 8},
        }}}
        stub = StubIndicator()
        requested = []

        indicator.build_menu(
            stub,
            sources,
            None,
            lambda: None,
            lambda *_args: None,
            lambda *_args: None,
            None,
            lambda host, slots: requested.append((host, slots)),
        )

        menu = stub.menus[0]
        host = next(item for item in menu.get_children() if item.get_label().startswith('Hogwild'))
        self.assertEqual(host.get_label(), 'Hogwild · 1 of 2 running')
        labels = menu_labels(host.get_submenu())
        self.assertIn('Agent slots', labels)
        self.assertIn('● 2', labels)
        self.assertIn('○ 4', labels)
        next(child for child in host.get_submenu().get_children() if child.get_label() == '○ 4').emit('activate')
        self.assertEqual(requested, [('hogwild', 4)])

    def test_agent_menu_does_not_include_github_actions(self):
        sources = indicator.read_system_sources(lambda: {'status': 'ready'})
        stub = StubIndicator()

        indicator.build_menu(
            stub,
            sources,
            None,
            lambda: None,
            lambda *_args: None,
            lambda *_args: None,
        )

        self.assertNotIn('GitHub Actions', menu_labels(stub.menus[0]))

    def test_opens_task_logs_before_the_native_session_connects(self):
        agent = {'id': 'a' * 64, 'session': {'_tag': 'Disconnected'}}
        with patch.object(indicator.webbrowser, 'open') as open_page:
            indicator.open_agent_watch(agent)
        open_page.assert_called_once_with('https://hogwild.tailcad325.ts.net/sessions?task=' + 'a' * 64)

    def test_encodes_routine_log_links(self):
        with patch.object(indicator.webbrowser, 'open') as open_page:
            indicator.open_agent_watch({'id': 'owner/site:ci-review:2026-10-08'})
        open_page.assert_called_once_with('https://hogwild.tailcad325.ts.net/sessions?task=owner%2Fsite%3Aci-review%3A2026-10-08')


class AgentControlRequestTest(unittest.TestCase):
    def test_sends_authenticated_pause_request(self):
        requests = []

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self):
                return b'{"_tag":"Paused","pausedAt":"2026-08-14T00:00:00.000Z"}'

        def open_request(request, timeout):
            requests.append((request, timeout))
            return Response()

        with tempfile.TemporaryDirectory() as directory:
            password_file = Path(directory) / 'dashboard-password'
            password_file.write_text('secret\n')
            with patch.object(indicator, 'PASSWORD_FILE', password_file), patch.object(
                indicator.urllib.request,
                'urlopen',
                side_effect=open_request,
            ):
                result = indicator.request_agent_control('pause')

        request, timeout = requests[0]
        self.assertEqual(result, {'_tag': 'Paused', 'pausedAt': '2026-08-14T00:00:00.000Z'})
        self.assertEqual(request.full_url, 'https://hogwild.tailcad325.ts.net/api/agents/pause')
        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(json.loads(request.data), {'source': 'tray', 'confirmGlobal': True})
        self.assertEqual(request.get_header('Origin'), 'https://hogwild.tailcad325.ts.net')
        self.assertEqual(request.get_header('Authorization'), 'Basic YWdlbnQ6c2VjcmV0')
        self.assertEqual(timeout, 3)

    def test_sends_a_durable_tray_restart_request(self):
        requests = []

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self):
                return b'{"_tag":"Requested","id":"restart-1","source":"tray","requestedAt":"2026-08-14T00:00:00.000Z"}'

        def open_request(request, timeout):
            requests.append((request, timeout))
            return Response()

        with tempfile.TemporaryDirectory() as directory:
            password_file = Path(directory) / 'dashboard-password'
            password_file.write_text('secret\n')
            with patch.object(indicator, 'PASSWORD_FILE', password_file), patch.object(
                indicator.urllib.request,
                'urlopen',
                side_effect=open_request,
            ):
                result = indicator.request_service_restart()

        request, timeout = requests[0]
        self.assertEqual(result['_tag'], 'Requested')
        self.assertEqual(request.full_url, 'https://hogwild.tailcad325.ts.net/api/service/restart')
        self.assertEqual(request.data, b'{"source":"tray"}')
        self.assertEqual(request.get_header('Content-type'), 'application/json')
        self.assertEqual(request.get_header('Origin'), 'https://hogwild.tailcad325.ts.net')
        self.assertEqual(timeout, 3)



class AgentSelectionTest(unittest.TestCase):
    def test_reads_the_selection_the_dashboard_sends(self):
        dashboard = {'agentSelection': {'_tag': 'Pinned', 'provider': 'opencode', 'model': None, 'reasoningEffort': 'high'}}

        self.assertEqual(
            indicator.agent_selection(dashboard),
            {'_tag': 'Pinned', 'provider': 'opencode', 'model': None, 'reasoningEffort': 'high'},
        )

    def test_reads_a_selection_that_follows_the_configuration(self):
        dashboard = {'agentSelection': {'_tag': 'FollowsConfiguration'}}

        self.assertEqual(indicator.agent_selection(dashboard), {'_tag': 'FollowsConfiguration'})

    def test_reports_no_selection_when_the_dashboard_is_unavailable(self):
        self.assertIsNone(indicator.agent_selection(None))
        self.assertIsNone(indicator.agent_selection({}))

    def test_marks_the_current_provider_model_and_reasoning_effort(self):
        choices = indicator.agent_selection_choices(selection_dashboard({
            '_tag': 'Pinned',
            'provider': 'opencode',
            'model': 'zai-coding-plan/glm-5.3-flash',
            'reasoningEffort': None,
        }, 'opencode'))
        selected = [entry['label'] for entry in choices if entry['_tag'] == 'Choice' and entry['selected']]

        self.assertEqual(selected, ['opencode', 'zai-coding-plan/glm-5.3-flash', 'Provider default'])

    def test_marks_following_the_configuration(self):
        choices = indicator.agent_selection_choices(selection_dashboard({'_tag': 'FollowsConfiguration'}, 'codex'))
        selected = [entry['label'] for entry in choices if entry['_tag'] == 'Choice' and entry['selected']]

        self.assertEqual(selected, ['Follow configuration', 'Provider default', 'Provider default'])

    def test_offers_a_way_back_to_the_configuration(self):
        choices = indicator.agent_selection_choices(selection_dashboard({
            '_tag': 'Pinned',
            'provider': 'opencode',
            'model': 'zai-coding-plan/glm-5.3-flash',
            'reasoningEffort': 'high',
        }, 'opencode'))
        follow = next(
            entry for entry in choices
            if entry['_tag'] == 'Choice' and entry['label'] == 'Follow configuration'
        )

        self.assertEqual(follow['selection'], {'_tag': 'FollowsConfiguration'})
        self.assertFalse(follow['selected'])

    def test_automatic_uses_the_configured_provider_order(self):
        choices = indicator.agent_selection_choices(selection_dashboard({
            '_tag': 'Pinned',
            'provider': 'codex',
            'model': None,
            'reasoningEffort': None,
        }, 'codex'))
        automatic = next(
            entry for entry in choices
            if entry['_tag'] == 'Choice' and entry['label'] == 'Automatic'
        )

        self.assertEqual(automatic['selection'], {
            '_tag': 'Automatic',
            'order': ['opencode', 'codex'],
        })

    def test_lists_the_configured_provider_models_while_following_the_configuration(self):
        choices = indicator.agent_selection_choices(selection_dashboard({'_tag': 'FollowsConfiguration'}, 'opencode'))
        models = [
            entry['selection']['model']
            for entry in choices
            if entry['_tag'] == 'Choice' and entry['selection'].get('_tag') == 'Pinned' and 'model' in entry['selection']
        ]

        self.assertIn('zai-coding-plan/glm-5.3-flash', models)
        self.assertNotIn('gpt-5.6-luna', models)

    def test_offers_only_the_models_of_the_selected_provider(self):
        choices = indicator.agent_selection_choices(selection_dashboard({
            '_tag': 'Pinned',
            'provider': 'codex',
            'model': None,
            'reasoningEffort': None,
        }, 'codex'))
        models = [
            entry['selection']['model']
            for entry in choices
            if entry['_tag'] == 'Choice'
            and 'model' in entry['selection']
            and entry['selection'].get('provider') == 'codex'
        ]

        self.assertIn('gpt-5.6-luna', models)
        self.assertNotIn('zai-coding-plan/glm-5.3-flash', models)

    def test_switching_provider_clears_the_model_and_reasoning_effort(self):
        choices = indicator.agent_selection_choices(selection_dashboard({
            '_tag': 'Pinned',
            'provider': 'codex',
            'model': 'gpt-5.6-luna',
            'reasoningEffort': 'max',
        }, 'codex'))
        opencode = next(
            entry for entry in choices
            if entry['_tag'] == 'Choice' and entry['label'] == 'opencode'
        )

        self.assertEqual(
            opencode['selection'],
            {'_tag': 'Pinned', 'provider': 'opencode', 'model': None, 'reasoningEffort': None},
        )

    def test_lists_nothing_without_a_selection(self):
        self.assertEqual(indicator.agent_selection_choices(None), [])
        self.assertEqual(indicator.agent_selection_choices({}), [])

    def test_sends_authenticated_agent_switch_request(self):
        requests = []

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self):
                return b'{"provider":"opencode","model":null,"reasoningEffort":null}'

        def open_request(request, timeout):
            requests.append((request, timeout))
            return Response()

        with tempfile.TemporaryDirectory() as directory:
            password_file = Path(directory) / 'dashboard-password'
            password_file.write_text('secret\n')
            with patch.object(indicator, 'PASSWORD_FILE', password_file), patch.object(
                indicator.urllib.request,
                'urlopen',
                side_effect=open_request,
            ):
                result = indicator.request_agent_select({'provider': 'opencode', 'model': None, 'reasoningEffort': None})

        request, timeout = requests[0]
        self.assertEqual(result, {'provider': 'opencode', 'model': None, 'reasoningEffort': None})
        self.assertEqual(request.full_url, 'https://hogwild.tailcad325.ts.net/api/agents/select')
        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(request.data, b'{"provider":"opencode","model":null,"reasoningEffort":null}')
        self.assertEqual(request.get_header('Content-type'), 'application/json')
        self.assertEqual(request.get_header('Origin'), 'https://hogwild.tailcad325.ts.net')
        self.assertEqual(request.get_header('Authorization'), 'Basic YWdlbnQ6c2VjcmV0')
        self.assertEqual(timeout, 3)


class WatchLogTest(unittest.TestCase):
    def test_formats_agent_commands_results_and_completion(self):
        timestamp = '2026-08-14T08:10:23.321Z'
        self.assertEqual(watch.format_event({
            'timestamp': timestamp,
            'type': 'event_msg',
            'payload': {'type': 'agent_message', 'message': 'Checking the failing test.'},
        }), '08:10:23  Agent\nChecking the failing test.')
        self.assertEqual(watch.format_event({
            'timestamp': timestamp,
            'type': 'response_item',
            'payload': {
                'type': 'custom_tool_call',
                'name': 'exec',
                'input': 'const r = await tools.exec_command({cmd:"pnpm test",yield_time_ms:30000});text(r.output)',
            },
        }), '08:10:23  $ pnpm test')
        self.assertEqual(watch.format_event({
            'timestamp': timestamp,
            'type': 'response_item',
            'payload': {'type': 'custom_tool_call_output', 'output': [
                {'type': 'input_text', 'text': 'Script completed\nOutput:\n'},
                {'type': 'input_text', 'text': 'passed\n'},
            ]},
        }), '08:10:23  Result\nScript completed\nOutput:\npassed')
        self.assertEqual(watch.format_event({
            'timestamp': timestamp,
            'type': 'event_msg',
            'payload': {'type': 'task_complete'},
        }), '08:10:23  Task complete')

    def test_finds_the_exact_newest_session_log(self):
        session_id = '019fff56-466c-7980-9a63-962018752af2'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            older = root / f'rollout-old-{session_id}.jsonl'
            newer = root / 'nested' / f'rollout-new-{session_id}.jsonl'
            older.write_text('{}\n')
            newer.parent.mkdir()
            newer.write_text('{}\n')
            os.utime(older, (1, 1))
            os.utime(newer, (2, 2))
            self.assertEqual(watch.find_session_log(session_id, root), newer)

        with self.assertRaisesRegex(ValueError, 'Invalid Codex session ID'):
            watch.find_session_log('../session', Path('/tmp'))

    def test_formats_an_opencode_command_and_validates_its_session(self):
        session_id = 'ses_fc1f02fd3ffeCm7SwBkWsH6YGb'
        self.assertEqual(watch.validate_session_id('opencode', session_id), session_id)
        with self.assertRaisesRegex(ValueError, 'Invalid opencode session ID'):
            watch.validate_session_id('opencode', '../session')

        self.assertEqual(watch.format_opencode_part({
            'type': 'tool',
            'tool': 'bash',
            'state': {
                'status': 'completed',
                'input': {'command': 'pnpm test'},
                'output': 'passed',
                'metadata': {'exit': 0},
            },
        }), '$ pnpm test\n[exit 0]\npassed')

    def test_loads_an_opencode_session_from_its_read_only_store(self):
        session_id = 'ses_fc1f02fd3ffeCm7SwBkWsH6YGb'
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / 'opencode.db'
            connection = sqlite3.connect(database)
            connection.executescript('''
                CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT);
                CREATE TABLE message (
                    id TEXT PRIMARY KEY,
                    session_id TEXT,
                    time_created INTEGER,
                    data TEXT
                );
                CREATE TABLE part (
                    id TEXT PRIMARY KEY,
                    message_id TEXT,
                    time_created INTEGER,
                    time_updated INTEGER,
                    data TEXT
                );
            ''')
            connection.execute(
                'INSERT INTO session VALUES (?, ?, ?)',
                (session_id, 'Review #24', '/tmp/example'),
            )
            connection.execute(
                'INSERT INTO message VALUES (?, ?, ?, ?)',
                ('msg_1', session_id, 1, '{"role":"assistant","finish":"stop"}'),
            )
            connection.execute(
                'INSERT INTO part VALUES (?, ?, ?, ?, ?)',
                ('part_1', 'msg_1', 2, 3, '{"type":"text","text":"Done."}'),
            )
            connection.commit()
            connection.close()

            session = watch.load_opencode_session(session_id, database)

        self.assertEqual(session['info'], {'title': 'Review #24', 'directory': '/tmp/example'})
        self.assertEqual(watch.format_opencode_part(watch.opencode_parts(session)[0]), 'Agent\nDone.')
        self.assertTrue(watch.opencode_session_complete(session))

    def test_renders_commands_with_terminal_syntax_highlighting(self):
        output = io.StringIO()
        event = {
            'timestamp': '2026-08-14T08:10:23.321Z',
            'type': 'response_item',
            'payload': {
                'type': 'custom_tool_call',
                'name': 'exec',
                'input': 'const r = await tools.exec_command({cmd:"pnpm test"});text(r.output)',
            },
        }

        self.assertTrue(watch.render_event(event, watch.Console(
            file=output,
            force_terminal=True,
            color_system='truecolor',
            width=100,
        )))
        self.assertIn('pnpm test', output.getvalue())
        self.assertIn('\x1b[', output.getvalue())

    def test_first_opencode_poll_tick_skips_history_before_the_initial_window(self):
        session_id = 'ses_fc1f02fd3ffeCm7SwBkWsH6YGb'
        parts = [
            {'id': f'part_{index}', 'type': 'text', 'text': f'message {index:03d}'}
            for index in range(100)
        ]

        def message(finish):
            return {'id': 'msg_1', 'info': {'role': 'assistant', 'finish': finish}, 'parts': parts}

        sessions = iter([
            {'info': {'title': 'Review #24', 'directory': '/tmp/example'}, 'messages': [message(None)]},
            {'info': {'title': 'Review #24', 'directory': '/tmp/example'}, 'messages': [message('stop')]},
        ])
        output = io.StringIO()
        console = watch.Console(file=output, force_terminal=False, width=200)

        with patch.object(watch, 'load_opencode_session', side_effect=lambda _id: next(sessions)), \
                patch.object(watch.time, 'sleep'), \
                patch.object(watch, 'Console', return_value=console), \
                patch.object(watch, 'input', lambda *_args: None):
            watch.watch_opencode(session_id)

        self.assertEqual(output.getvalue().count('message 005'), 0)
        self.assertEqual(output.getvalue().count('message 099'), 1)


class TrayHostTest(unittest.TestCase):
    def test_assigns_live_tasks_to_hosts_and_keeps_waiting_tasks_visible(self):
        def agent(task_id):
            return {'_tag': 'ActiveAgent', 'id': task_id, 'role': 'issue_triage',
                    'repository': 'harlan-zw/example', 'itemNumber': 12,
                    'subjectUrl': 'https://github.com/harlan-zw/example/issues/12',
                    'progress': {'label': task_id}, 'session': {'_tag': 'Disconnected'}}
        dashboard = {'status': 'ready', 'agents': [agent('remote'), agent('local'), agent('waiting')],
                     'hostTasks': [{'host': 'hogwild', 'taskId': 'remote'}, {'host': 'desktop', 'taskId': 'local'}],
                     'desktop': {'connected': True, 'report': {'reservedGiB': 12, 'memoryGiB': 16}}}
        stub = StubIndicator()
        indicator.build_menu(stub, {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': dashboard}},
                             None, lambda: None, lambda *_: None, lambda *_: None)
        menu = stub.menus[0]
        for host, task_id in [('Hogwild', 'remote'), ('Desktop', 'local')]:
            section = next(item for item in menu.get_children() if item.get_label().startswith(host + ' ·'))
            task = next(item for item in section.get_submenu().get_children() if item.get_submenu())
            self.assertEqual(menu_labels(task.get_submenu())[0], task_id)
        self.assertTrue(any(item.get_submenu() and 'waiting' in menu_labels(item.get_submenu())
                            for item in menu.get_children()))
        self.assertIn('Desktop memory · 12 / 16 GiB', menu_labels(menu))

    def test_running_jobs_use_host_status_when_github_lags(self):
        runner = {'Activity': {'_tag': 'Running', 'job': 'unit'}, 'Names': 'runner-1',
                  'RunnerLabels': {'com.harlanzw.desktop-runner.repository': 'harlan-zw/example'}}
        stub = StubIndicator()
        runner_indicator.build_menu(stub, {'_tag': 'Available', 'hosts': [
            {'_tag': 'Available', 'name': 'Desktop', 'runners': [runner]}]},
            {'_tag': 'Available', 'jobs': []}, None, lambda: None, lambda *_: None)
        labels = menu_labels(stub.menus[0])
        self.assertNotIn('Running jobs · 0', labels)
        host = next(item for item in stub.menus[0].get_children() if 'Desktop' in item.get_label())
        self.assertTrue(any('Running · unit' in label for label in menu_labels(host.get_submenu())))

    def test_surfaces_docker_permission_error(self):
        def denied(host):
            raise subprocess.CalledProcessError(1, ['docker', 'ps'], stderr='permission denied on Docker socket')
        with patch.object(runner_indicator, 'request_runners', denied):
            result = runner_indicator.request_runner_host({'name': 'Hogwild', 'dockerHost': 'ssh://hogwild'})
        self.assertIn('permission denied on Docker socket', result['message'])

    def test_shows_hogwild_shared_memory_and_paused_expansion_in_agent_tray(self):
        dashboard = {
            'status': 'ready',
            'agentControl': {'_tag': 'Paused', 'pausedAt': '2026-11-26T00:00:00Z'},
            'serviceUpdate': {'_tag': 'Available', 'deployedCommit': 'a' * 40, 'latestCommit': 'b' * 40, 'checkedAt': '2026-11-26T00:00:00Z'},
            'agents': [],
            'queue': [{'position': 1, 'repository': 'harlan-zw/example', 'number': 42, 'subjectUrl': 'https://github.com/harlan-zw/example/pull/42', 'state': {'_tag': 'Queued'}}],
            'incidents': [],
            'hostCapacity': {
                'localActive': 0,
                'localMaximum': 4,
                'desktopActive': 0,
                'desktopMaximum': 2,
                'desktopAvailable': True,
                'localMemory': {
                    'memoryGiB': 42,
                    'actionsMemoryGiB': 52,
                    'reservedGiB': 40,
                    'maintenanceReserve': 0,
                    'actions': 6,
                    'agents': 0,
                },
            },
            'desktop': {'connected': True, 'current': True, 'report': {'reservedGiB': 0, 'memoryGiB': 16}},
        }
        stub = StubIndicator()
        indicator.build_menu(
            stub,
            {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': dashboard}},
            None,
            lambda: None,
            lambda *_: None,
            lambda *_: None,
        )
        labels = menu_labels(stub.menus[0])
        self.assertIn('🟡 Paused · Actions expanded (52 GiB) · 1 in Queue', labels)
        self.assertIn('⬆ Service update available', labels)
        self.assertIn('Hogwild memory · 40 / 52 GiB · 6 Actions · +10 GiB paused', labels)
        self.assertIn('Desktop memory · 0 / 16 GiB · Reserve released', labels)

    def test_parses_runner_capacity_holds_and_surfaces_them_in_runner_tray(self):
        snapshot = {
            'budgets': {'cpu': 48, 'memoryBytes': 52 * 1024 ** 3, 'memoryHeadroomBytes': 8 * 1024 ** 3},
            'pools': [
                {
                    'name': 'gscdump-com-ci',
                    'repository': 'harlan-zw/gscdump.com',
                    'live': 2,
                    'maximum': 4,
                    'queued': 3,
                    'cpuPerRunner': 4,
                    'memoryLimitBytes': 8 * 1024 ** 3,
                    'memoryReservationBytes': 6 * 1024 ** 3,
                    'hold': {
                        '_tag': 'MemoryBudget',
                        'budgetBytes': 52 * 1024 ** 3,
                        'inFlightBytes': 48 * 1024 ** 3,
                        'poolBytes': 6 * 1024 ** 3,
                    },
                },
            ],
            'runners': [{'name': 'runner-1', 'job': {'name': 'unit', 'startedAt': 940000}}],
        }
        capacity = runner_indicator.parse_runner_snapshot_details(snapshot)
        self.assertEqual(capacity['cpuReserved'], 8)
        self.assertEqual(capacity['cpuBudget'], 48)
        self.assertEqual(capacity['memoryReservedGiB'], '16')
        self.assertEqual(capacity['memoryBudgetGiB'], '52')
        self.assertEqual(len(capacity['heldPools']), 1)

        runner = {
            'Activity': {'_tag': 'Running', 'job': 'unit'},
            'Names': 'runner-1',
            'RunnerLabels': {'com.harlanzw.desktop-runner.repository': 'harlan-zw/gscdump.com'},
        }
        source = {'_tag': 'Available', 'hosts': [{
            '_tag': 'Available',
            'name': 'Hogwild',
            'runners': [runner],
            'capacity': capacity,
        }]}
        jobs = {'_tag': 'Available', 'jobs': [
            {'_tag': 'Queued', 'repository': 'harlan-zw/gscdump.com', 'workflow': 'CI', 'name': 'test', 'url': 'https://github.com/harlan-zw/gscdump.com/actions/runs/1'},
        ]}
        self.assertEqual(
            runner_indicator.indicator_summary(source, jobs),
            ('🟢 1 · 1q', 'GitHub Actions · 1 self-hosted runner · 1 running · 1 queued · 1 held'),
        )
        self.assertEqual(
            runner_indicator.runner_label(runner, started_at_ms=940000, now=1000),
            '🟢 Running · unit · 1m 0s · harlan-zw/gscdump.com · runner-1',
        )
        stub = StubIndicator()
        runner_indicator.build_menu(stub, source, jobs, None, lambda: None, lambda *_: None)
        labels = menu_labels(stub.menus[0])
        self.assertIn('🟠 Held pools · 1', labels)
        self.assertIn('🟢 Hogwild · 1 running · 16/52 GiB · 8/48 CPU · 1 held', labels)
        host_item = next(item for item in stub.menus[0].get_children() if (item.get_label() or '').startswith('🟢 Hogwild'))
        host_labels = menu_labels(host_item.get_submenu())
        self.assertIn('Memory · 16 / 52 GiB (keeps 8 GiB)', host_labels)
        self.assertIn('CPU · 8 / 48 reserved', host_labels)
        self.assertTrue(any('gscdump-com-ci · Memory budget' in (label or '') for label in host_labels))


class PulldIndicatorTest(unittest.TestCase):
    def test_surfaces_active_pulld_runs_in_indicator_summary_even_with_hga_incidents(self):
        pulld_running_and_queued = {
            '_tag': 'Connected',
            'relayUrl': 'https://pulld-relay.harlanzw.workers.dev',
            'connectedWorkers': 1,
            'activeJobs': 2,
            'daemons': [{'daemonId': 'd1', 'hostname': 'hogwild', 'maxConcurrency': 4, 'activeJobs': 2, 'drivers': []}],
            'jobs': [
                {'id': 'j1', 'repo': 'harlan-zw/pulld', 'trigger': 'pr_review', 'backend': 'claude', 'state': 'running', 'createdAt': '2026-12-13T02:58:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                {'id': 'j2', 'repo': 'harlan-zw/harlan-agent-kit', 'trigger': 'repair', 'backend': 'codex', 'state': 'running', 'createdAt': '2026-12-13T02:57:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                {'id': 'j3', 'repo': 'harlan-zw/mdream', 'trigger': 'issue_opened', 'backend': 'auto', 'state': 'queued', 'createdAt': '2026-12-13T02:59:30.000Z', 'updatedAt': '2026-12-13T02:59:30.000Z'},
            ],
            'checkedAt': '2026-12-13T03:00:00.000Z',
        }

        # Clear HGA + active Pulld jobs (running + queued)
        self.assertEqual(
            indicator.indicator_summary({'agentControl': {'_tag': 'Running'}, 'queue': [], 'pulldBridge': pulld_running_and_queued}, [], None),
            ('🟢 2 · 1q', 'Pulld · 2 running · 1 queued · Queue empty'),
        )

        # ActionRequired HGA incident must not mask active Pulld runs
        incident_dashboard = {
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'incidents': [{'recovery': {'_tag': 'ActionRequired'}, 'severity': 'error'}],
            'pulldBridge': {
                '_tag': 'Connected',
                'connectedWorkers': 1,
                'activeJobs': 1,
                'jobs': [{'id': 'j1', 'repo': 'harlan-zw/pulld', 'trigger': 'pr_review', 'backend': 'claude', 'state': 'running', 'createdAt': '2026-12-13T02:58:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'}],
                'checkedAt': '2026-12-13T03:00:00.000Z',
            },
        }
        self.assertEqual(
            indicator.indicator_summary(incident_dashboard, [], None),
            ('🔴 · 🟢 1', 'Harlan GitHub Agent · Action required · Pulld · 1 running'),
        )

        # Retrying HGA incident must also preserve active Pulld runs
        retrying_dashboard = {
            'status': 'degraded',
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'incidents': [],
            'pulldBridge': pulld_running_and_queued,
        }
        self.assertEqual(
            indicator.indicator_summary(retrying_dashboard, [], None),
            ('🟠 · 🟢 2 · 1q', 'Harlan GitHub Agent retrying · Queue empty · Pulld · 2 running · 1 queued'),
        )

        # /health-only fallback (no jobs array, only activeJobs count)
        health_only_dashboard = {
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'pulldBridge': {
                '_tag': 'Connected',
                'connectedWorkers': 1,
                'activeJobs': 3,
                'checkedAt': '2026-12-13T03:00:00.000Z',
            },
        }
        self.assertEqual(
            indicator.indicator_summary(health_only_dashboard, [], None),
            ('🟢 3', 'Pulld · 3 running · Queue empty'),
        )

    def test_builds_pulld_menu_section_with_active_jobs_and_recent_runs_submenu(self):
        now = datetime(2026, 12, 13, 3, 5, 0, tzinfo=timezone.utc).timestamp()
        dashboard = {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'agents': [],
            'queue': [],
            'incidents': [],
            'pulldBridge': {
                '_tag': 'Connected',
                'relayUrl': 'https://pulld-relay.harlanzw.workers.dev',
                'connectedWorkers': 1,
                'activeJobs': 1,
                'daemons': [{'daemonId': 'd1', 'hostname': 'hogwild', 'maxConcurrency': 4, 'activeJobs': 1, 'drivers': []}],
                'jobs': [
                    {
                        'id': 'job-run',
                        'repo': 'harlan-zw/harlan-agent-kit',
                        'trigger': 'pr_review',
                        'backend': 'claude',
                        'state': 'running',
                        'daemonId': 'd1',
                        'createdAt': '2026-12-13T03:02:00.000Z',
                        'updatedAt': '2026-12-13T03:04:50.000Z',
                    },
                    {
                        'id': 'job-queue',
                        'repo': 'harlan-zw/pulld',
                        'trigger': 'repair',
                        'backend': 'codex',
                        'state': 'queued',
                        'createdAt': '2026-12-13T03:04:00.000Z',
                        'updatedAt': '2026-12-13T03:04:00.000Z',
                    },
                    {
                        'id': 'job-ok',
                        'repo': 'harlan-zw/mdream',
                        'trigger': 'pr_review',
                        'backend': 'claude',
                        'state': 'succeeded',
                        'createdAt': '2026-12-13T02:50:00.000Z',
                        'updatedAt': '2026-12-13T02:55:00.000Z',
                    },
                    {
                        'id': 'job-fail',
                        'repo': '../bad-repo',
                        'trigger': 'ci_failure',
                        'backend': 'codex',
                        'state': 'failed',
                        'createdAt': '2026-12-13T02:00:00.000Z',
                        'updatedAt': '2026-12-13T02:05:00.000Z',
                    },
                ],
                'checkedAt': '2026-12-13T03:05:00.000Z',
            },
        }
        stub = StubIndicator()
        with patch.object(indicator.time, 'time', return_value=now):
            indicator.build_menu(
                stub,
                {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': dashboard}},
                None,
                lambda: None,
                lambda *_: None,
                lambda *_: None,
            )

        menu = stub.menus[0]
        labels = menu_labels(menu)
        self.assertIn('Open agent.harlanzw.com', labels)
        self.assertIn('🟢 Pulld · hogwild 1/4 active · 1 queued', labels)
        self.assertIn('🟢 pr_review · harlan-zw/harlan-agent-kit · claude · 3m', labels)
        self.assertIn('🔵 repair · harlan-zw/pulld · codex · 1m', labels)

        active_item = next(
            item for item in menu.get_children()
            if item.get_label() == '🟢 pr_review · harlan-zw/harlan-agent-kit · claude · 3m'
        )
        with patch.object(indicator.webbrowser, 'open') as open_page:
            active_item.emit('activate')
        open_page.assert_called_once_with('https://github.com/harlan-zw/harlan-agent-kit/actions')

        recent = next(
            item for item in menu.get_children()
            if (item.get_label() or '').startswith('Recent Pulld runs')
        )
        self.assertEqual(recent.get_label(), 'Recent Pulld runs · 2')
        recent_children = recent.get_submenu().get_children()
        self.assertEqual(menu_labels(recent.get_submenu()), [
            '✅ pr_review · harlan-zw/mdream · 10m ago',
            '🔴 ci_failure · ../bad-repo · 1h ago',
        ])
        self.assertTrue(recent_children[0].get_sensitive())
        self.assertFalse(recent_children[1].get_sensitive())

    def test_surfaces_pulld_idle_no_workers_and_unavailable_states_in_menu(self):
        cases = [
            (
                {
                    '_tag': 'Connected',
                    'connectedWorkers': 1,
                    'activeJobs': 0,
                    'daemons': [{'daemonId': 'd1', 'hostname': 'hogwild', 'maxConcurrency': 4, 'activeJobs': 0, 'drivers': []}],
                    'jobs': [],
                    'checkedAt': '2026-12-13T03:00:00.000Z',
                },
                '⚪ Pulld · idle (hogwild 0/4)',
            ),
            (
                {
                    '_tag': 'Connected',
                    'connectedWorkers': 1,
                    'activeJobs': 2,
                    'checkedAt': '2026-12-13T03:00:00.000Z',
                },
                '🟢 Pulld · 2 active · 1 bridge',
            ),
            (
                {
                    '_tag': 'NoWorkers',
                    'activeJobs': 0,
                    'daemons': [],
                    'jobs': [],
                    'checkedAt': '2026-12-13T03:00:00.000Z',
                },
                '🟠 Pulld · no bridges connected',
            ),
            (
                {
                    '_tag': 'Unavailable',
                    'reason': 'Relay health returned HTTP 502.',
                    'checkedAt': '2026-12-13T03:00:00.000Z',
                },
                '🔴 Pulld · unavailable · Relay health returned HTTP 502.',
            ),
        ]

        for bridge, expected_label in cases:
            with self.subTest(expected=expected_label):
                stub = StubIndicator()
                indicator.build_menu(
                    stub,
                    {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {
                        'status': 'ready',
                        'agentControl': {'_tag': 'Running'},
                        'pulldBridge': bridge,
                    }}},
                    None,
                    lambda: None,
                    lambda *_: None,
                    lambda *_: None,
                )
                self.assertIn(expected_label, menu_labels(stub.menus[0]))

    def test_state_signature_ignores_pulld_checked_at_and_running_job_updated_at(self):
        def make_sources(checked_at, job_updated_at, job_state='running'):
            return {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': {
                'generatedAt': checked_at,
                'pulldBridge': {
                    '_tag': 'Connected',
                    'connectedWorkers': 1,
                    'activeJobs': 1 if job_state == 'running' else 0,
                    'jobs': [{
                        'id': 'j1',
                        'repo': 'harlan-zw/pulld',
                        'trigger': 'pr_review',
                        'backend': 'claude',
                        'state': job_state,
                        'createdAt': '2026-12-13T03:00:00.000Z',
                        'updatedAt': job_updated_at,
                    }],
                    'checkedAt': checked_at,
                },
            }}}

        sig1 = indicator.state_signature(make_sources('2026-12-13T03:00:05.000Z', '2026-12-13T03:00:04.000Z'), None, '🟢 1', 'Pulld · 1 running')
        sig2 = indicator.state_signature(make_sources('2026-12-13T03:00:10.000Z', '2026-12-13T03:00:09.000Z'), None, '🟢 1', 'Pulld · 1 running')
        sig3 = indicator.state_signature(make_sources('2026-12-13T03:00:15.000Z', '2026-12-13T03:00:14.000Z', 'succeeded'), None, '⚪', '0 agents running')

        self.assertEqual(sig1, sig2)
        self.assertNotEqual(sig1, sig3)

    def test_formats_pr_issue_references_and_validates_deep_links(self):
        now = datetime(2026, 12, 13, 3, 5, 0, tzinfo=timezone.utc).timestamp()

        pr_job = {
            'id': 'j-pr',
            'repo': 'harlan-zw/pulld',
            'trigger': 'pr_review',
            'backend': 'claude',
            'state': 'running',
            'prNumber': 125,
            'createdAt': '2026-12-13T03:04:00.000Z',
            'updatedAt': '2026-12-13T03:04:30.000Z',
        }
        self.assertEqual(
            indicator.pulld_active_job_label(pr_job, now),
            '🟢 pr_review · harlan-zw/pulld #125 · claude · 1m',
        )
        self.assertEqual(
            indicator.pulld_job_url(pr_job),
            'https://github.com/harlan-zw/pulld/pull/125',
        )

        issue_job = {
            'id': 'j-issue',
            'repo': 'harlan-zw/harlan-agent-kit',
            'trigger': 'issue_triage',
            'state': 'succeeded',
            'issueNumber': 42,
            'createdAt': '2026-12-13T02:50:00.000Z',
            'updatedAt': '2026-12-13T02:55:00.000Z',
        }
        self.assertEqual(
            indicator.pulld_recent_job_label(issue_job, now),
            '✅ issue_triage · harlan-zw/harlan-agent-kit #42 · 10m ago',
        )
        self.assertEqual(
            indicator.pulld_job_url(issue_job),
            'https://github.com/harlan-zw/harlan-agent-kit/issues/42',
        )

        run_url_job = {
            **pr_job,
            'runUrl': 'https://github.com/harlan-zw/pulld/actions/runs/987654',
        }
        self.assertEqual(
            indicator.pulld_job_url(run_url_job),
            'https://github.com/harlan-zw/pulld/actions/runs/987654',
        )

        for bad_url in (
            'http://github.com/harlan-zw/pulld/actions/runs/1',
            'https://evil.example/harlan-zw/pulld/pull/1',
            'https://user@github.com/harlan-zw/pulld/pull/1',
            'https://github.com/harlan-zw/pulld/../evil',
            'https://github.com/harlan-zw/pulld/settings',
            'https://github.com/login',
            'javascript:alert(1)',
        ):
            with self.subTest(bad_url=bad_url):
                self.assertEqual(
                    indicator.pulld_job_url({'repo': 'harlan-zw/pulld', 'prNumber': 125, 'runUrl': bad_url}),
                    'https://github.com/harlan-zw/pulld/pull/125',
                )

        self.assertIsNone(indicator.pulld_job_url({'repo': '../escape', 'prNumber': 125}))
        self.assertEqual(
            indicator.pulld_job_url({'repo': 'harlan-zw/pulld', 'prNumber': 0, 'issueNumber': True}),
            'https://github.com/harlan-zw/pulld/actions',
        )

    def test_warns_in_indicator_summary_when_pulld_bridge_is_offline_or_unavailable(self):
        self.assertEqual(
            indicator.indicator_summary(
                {
                    'agentControl': {'_tag': 'Running'},
                    'queue': [],
                    'pulldBridge': {'_tag': 'NoWorkers', 'activeJobs': 0, 'checkedAt': '2026-12-13T03:00:00.000Z'},
                },
                [],
                None,
            ),
            ('🟠', 'Pulld · no bridges connected · Queue empty'),
        )
        self.assertEqual(
            indicator.indicator_summary(
                {
                    'agentControl': {'_tag': 'Running'},
                    'queue': [],
                    'pulldBridge': {'_tag': 'Unavailable', 'reason': 'HTTP 503', 'checkedAt': '2026-12-13T03:00:00.000Z'},
                },
                [],
                None,
            ),
            ('🟠', 'Pulld · unavailable · Queue empty'),
        )

    def test_decouples_legacy_queue_action_required_from_top_bar_red_badge_while_keeping_queue_counts(self):
        legacy_queue = [
            {
                'position': index + 1,
                'repository': 'harlan-zw/example',
                'number': index + 10,
                'subjectUrl': f'https://github.com/harlan-zw/example/pull/{index + 10}',
                'state': {'_tag': 'ActionRequired'},
            }
            for index in range(3)
        ]
        dashboard = {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'agents': [],
            'queue': legacy_queue,
            'incidents': [],
            'pulldBridge': {
                '_tag': 'Connected',
                'connectedWorkers': 1,
                'activeJobs': 0,
                'providers': [{'kind': 'codex', 'id': 'local:codex', 'ready': True}],
                'daemons': [{'daemonId': 'd1', 'hostname': 'hogwild', 'maxConcurrency': 4, 'activeJobs': 0, 'drivers': [{'kind': 'codex', 'id': 'local:codex', 'ready': True}]}],
                'jobs': [],
                'checkedAt': '2026-12-13T03:00:00.000Z',
            },
        }

        self.assertEqual(indicator.dashboard_attention(dashboard), {'_tag': 'Clear'})
        self.assertEqual(
            indicator.indicator_summary(dashboard, [], None),
            ('⚪', '0 agents running · 3 in Queue'),
        )

        # Running Pulld jobs show clean green badge even with legacy ActionRequired queue items
        busy_dashboard = {
            **dashboard,
            'pulldBridge': {
                **dashboard['pulldBridge'],
                'activeJobs': 2,
                'jobs': [
                    {'id': 'j1', 'repo': 'harlan-zw/pulld', 'trigger': 'pr_review', 'backend': 'codex', 'state': 'running', 'createdAt': '2026-12-13T02:58:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                    {'id': 'j2', 'repo': 'harlan-zw/mdream', 'trigger': 'pr_review', 'backend': 'codex', 'state': 'running', 'createdAt': '2026-12-13T02:57:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                ],
            },
        }
        self.assertEqual(
            indicator.indicator_summary(busy_dashboard, [], None),
            ('🟢 2', 'Pulld · 2 running · 3 in Queue'),
        )

        stub = StubIndicator()
        indicator.build_menu(
            stub,
            {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': dashboard}},
            None,
            lambda: None,
            lambda *_: None,
            lambda *_: None,
        )
        labels = menu_labels(stub.menus[0])
        self.assertIn('Queue · 3 · 3 action required', labels)

    def test_surfaces_unhealthy_pulld_drivers_in_tray_summary_menu_and_signature(self):
        auth_detail = 'Claude authentication failed. Run claude auth login, then retry doctor.'
        unhealthy_bridge = {
            '_tag': 'Connected',
            'relayUrl': 'https://pulld-relay.harlanzw.workers.dev',
            'connectedWorkers': 1,
            'activeJobs': 0,
            'providers': [
                {'kind': 'claude', 'id': 'local:claude', 'ready': False, 'detail': auth_detail},
                {'kind': 'codex', 'id': 'local:codex', 'ready': True},
            ],
            'daemons': [{
                'daemonId': 'daemon-hogwild',
                'hostname': 'hogwild',
                'maxConcurrency': 4,
                'activeJobs': 0,
                'drivers': [
                    {'kind': 'claude', 'id': 'local:claude', 'ready': False, 'detail': auth_detail},
                    {'kind': 'codex', 'id': 'local:codex', 'ready': True},
                ],
            }],
            'jobs': [],
            'checkedAt': '2026-12-13T03:00:00.000Z',
        }
        idle_dashboard = {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'incidents': [],
            'pulldBridge': unhealthy_bridge,
        }

        self.assertEqual(
            indicator.indicator_summary(idle_dashboard, [], None),
            ('🟠', 'Pulld · claude auth needed · Queue empty'),
        )

        # Running Pulld jobs keep count alongside amber warning
        running_dashboard = {
            **idle_dashboard,
            'pulldBridge': {
                **unhealthy_bridge,
                'activeJobs': 2,
                'jobs': [
                    {'id': 'j1', 'repo': 'harlan-zw/pulld', 'trigger': 'pr_review', 'backend': 'codex', 'state': 'running', 'createdAt': '2026-12-13T02:58:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                    {'id': 'j2', 'repo': 'harlan-zw/mdream', 'trigger': 'pr_review', 'backend': 'codex', 'state': 'running', 'createdAt': '2026-12-13T02:57:00.000Z', 'updatedAt': '2026-12-13T02:59:00.000Z'},
                ],
            },
        }
        self.assertEqual(
            indicator.indicator_summary(running_dashboard, [], None),
            ('🟠 · 🟢 2', 'Pulld · claude auth needed · 2 running · Queue empty'),
        )

        # Higher-severity Service incident still takes precedence over amber driver warning
        incident_dashboard = {
            **running_dashboard,
            'incidents': [{'recovery': {'_tag': 'ActionRequired'}, 'severity': 'error'}],
        }
        self.assertEqual(
            indicator.indicator_summary(incident_dashboard, [], None),
            ('🔴 · 🟢 2', 'Harlan GitHub Agent · Action required · Pulld · 2 running'),
        )

        # Menu lists unhealthy driver right beneath the Pulld status header
        stub = StubIndicator()
        indicator.build_menu(
            stub,
            {'harlanGithubAgent': {'_tag': 'Available', 'dashboard': idle_dashboard}},
            None,
            lambda: None,
            lambda *_: None,
            lambda *_: None,
        )
        labels = menu_labels(stub.menus[0])
        status_index = next(i for i, label in enumerate(labels) if label and 'Pulld · idle (hogwild 0/4)' in label)
        self.assertEqual(labels[status_index + 1], f'⚠️ claude · {auth_detail}')

        # state_signature reflects driver readiness and detail changes immediately
        healthy_dashboard = {
            **idle_dashboard,
            'pulldBridge': {
                **unhealthy_bridge,
                'providers': [
                    {'kind': 'claude', 'id': 'local:claude', 'ready': True, 'detail': 'Authenticated.'},
                    {'kind': 'codex', 'id': 'local:codex', 'ready': True},
                ],
                'daemons': [{
                    **unhealthy_bridge['daemons'][0],
                    'drivers': [
                        {'kind': 'claude', 'id': 'local:claude', 'ready': True, 'detail': 'Authenticated.'},
                        {'kind': 'codex', 'id': 'local:codex', 'ready': True},
                    ],
                }],
            },
        }
        sig_unhealthy = indicator.state_signature({'harlanGithubAgent': {'_tag': 'Available', 'dashboard': idle_dashboard}}, None, '🟠', 'Pulld · claude auth needed · Queue empty')
        sig_healthy = indicator.state_signature({'harlanGithubAgent': {'_tag': 'Available', 'dashboard': healthy_dashboard}}, None, '⚪', '0 agents running · Queue empty')
        self.assertNotEqual(sig_unhealthy, sig_healthy)

        # /health-only providers fallback (no daemons array) still surfaces unhealthy driver
        health_unhealthy = {
            'status': 'ready',
            'agentControl': {'_tag': 'Running'},
            'queue': [],
            'incidents': [],
            'pulldBridge': {
                '_tag': 'Connected',
                'connectedWorkers': 1,
                'activeJobs': 0,
                'providers': [{'kind': 'claude', 'id': 'local:claude', 'ready': False, 'detail': auth_detail}],
                'checkedAt': '2026-12-13T03:00:00.000Z',
            },
        }
        self.assertEqual(
            indicator.indicator_summary(health_unhealthy, [], None),
            ('🟠', 'Pulld · claude auth needed · Queue empty'),
        )


if __name__ == '__main__':
    unittest.main()
