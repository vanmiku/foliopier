"""Owner sharing guidance regressions; isolated server, mocked network status only."""
from pathlib import Path
import json
from datetime import datetime, timedelta, timezone
import runpy
import sys
import unittest

_base = runpy.run_path(str(Path(__file__).with_name('ui-review.py')), run_name='share_owner_base')['ReviewUI']


class ShareOwnerUI(_base):
    def status_fixture(self, **changes):
        value = {'enabled': True, 'phase': 'configured', 'publicUrl': 'https://example.ts.net:8443',
                 'pdfReady': True, 'externalVerified': False, 'checks': {'installed': True, 'loggedIn': True,
                 'https': True, 'configured': True, 'funnel': True, 'localReady': True}, 'errorCode': '',
                 'authUrl': '', 'activeShares': 0, **changes}
        self.page.route('**/api/sharing/status', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps(value)))
        return value

    def test_persisted_setup_error_explains_port_conflict_after_reload(self):
        self.status_fixture(enabled=False, phase='error', errorCode='SHARE_PORT_BUSY')
        self.go('/settings?section=access')
        status = self.page.locator('[data-sharing-status]')
        self.assertIn('dedicated sharing ports are in use', status.inner_text())
        self.page.reload()
        status.filter(has_text='dedicated sharing ports are in use').wait_for()
        self.assertNotEqual(status.inner_text(), 'Internet sharing is off.')

    def test_share_list_failure_can_retry_without_overwriting_setup_status(self):
        self.status_fixture()
        requests = []

        def list_shares(route):
            requests.append(route.request.url)
            if len(requests) == 1:
                self.assertIn('Loading shares', self.page.locator('[data-sharing-list-status]').inner_text())
                route.fulfill(status=503, json={'error': 'Temporarily unavailable'})
            else:
                route.fulfill(json={'shares': [], 'comments': []})

        self.page.route('**/api/shares?details=1', list_shares)
        self.go('/settings?section=access')
        network = self.page.locator('[data-sharing-status]')
        network.filter(has_text='Internet sharing is on.').wait_for()
        self.assertEqual(requests, [])
        self.page.locator('.set-share-management summary').click()
        list_status = self.page.locator('[data-sharing-list-status]')
        list_status.filter(has_text='Could not load shares.').wait_for()
        self.assertEqual(network.inner_text(), 'Internet sharing is on.')
        self.page.get_by_role('button', name='Retry loading shares').click()
        self.page.locator('[data-sharing-management]').get_by_text('No shares yet.').wait_for()
        self.assertFalse(list_status.is_visible())
        self.assertEqual(network.inner_text(), 'Internet sharing is on.')
        self.assertEqual(len(requests), 2)

    def test_article_warns_when_pdf_is_not_ready(self):
        self.status_fixture(pdfReady=False)
        self.publish('owner-pdf-readiness', '# Owner article')
        self.go('/p/test/owner-pdf-readiness')
        self.page.locator('[data-share-open]').click()
        warning = self.page.locator('[data-sharing-article-pdf]')
        warning.wait_for()
        self.assertIn('PDF downloads are not ready', warning.inner_text())
        self.assertIn('Chrome or Edge', warning.inner_text())
        self.assertTrue(warning.get_by_role('link', name='Set up PDF downloads').is_visible())

    def test_stale_secondary_document_link_keeps_file_context(self):
        self.status_fixture()
        folder = self.tmp / 'owner-secondary'; folder.mkdir()
        (folder / 'main.md').write_text('# Main document')
        (folder / 'secondary.md').write_text('# Secondary document')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'owner-secondary', '--json')
        self.page.route('**/api/shares', lambda route: route.fulfill(status=409, content_type='application/json',
            body=json.dumps({'code': 'DOCUMENT_UPDATED', 'error': 'Document updated.'})))
        self.go('/p/test/owner-secondary?f=secondary.md')
        self.page.locator('[data-share-open]').click()
        self.page.locator('[data-share-submit]').click()
        link = self.page.locator('[data-share-owner-status]').get_by_role('link', name='Open latest version')
        link.wait_for()
        self.assertEqual(link.get_attribute('href'), '/p/test/owner-secondary?f=secondary.md')

    def test_unsupported_client_and_pending_cleanup_have_actions(self):
        self.status_fixture(enabled=False, phase='error', errorCode='TAILSCALE_UNSUPPORTED')
        self.go('/settings?section=access')
        self.page.locator('[data-sharing-status]').filter(has_text='Update Tailscale').wait_for()
        self.assertTrue(self.page.get_by_role('link', name='Update Tailscale').is_visible())
        self.page.locator('[data-sharing-help] summary').click()
        self.assertTrue(self.page.locator('[data-sharing-client-help]').is_visible())
        self.page.unroute('**/api/sharing/status')
        self.status_fixture(enabled=False, phase='error', errorCode='FUNNEL_CLEANUP_FAILED', cleanupPending=True)
        self.go('/settings?section=access')
        self.page.locator('[data-sharing-status]').filter(has_text='public entry could not be removed').wait_for()
        self.assertTrue(self.page.get_by_role('button', name='Finish disabling sharing').is_visible())

    def test_returning_from_authorization_resumes_setup_once(self):
        ready = self.status_fixture()
        self.page.unroute('**/api/sharing/status')
        self.status_fixture(enabled=False, phase='authorization', errorCode='AUTHORIZATION_REQUIRED',
                            authUrl='https://login.tailscale.com/f/test')
        calls = []
        def setup(route):
            calls.append(route.request.post_data_json)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(ready))
        self.page.route('**/api/sharing/setup', setup)
        self.go('/settings?section=access')
        auth = self.page.locator('[data-sharing-auth]')
        auth.wait_for()
        self.assertEqual(auth.get_attribute('href'), 'https://login.tailscale.com/f/test')
        auth.evaluate("(el) => { el.addEventListener('click', e => e.preventDefault(), {once:true}); el.click(); }")
        self.page.evaluate("window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))")
        self.page.locator('[data-sharing-status]').filter(has_text='Internet sharing is on.').wait_for()
        self.assertEqual(calls, [{'action': 'enable'}])

    def test_article_enables_sharing_in_place_and_keeps_the_draft(self):
        ready = self.status_fixture()
        self.page.unroute('**/api/sharing/status')
        pending = self.status_fixture(enabled=False, phase='off', publicUrl='')
        self.publish('browser-enable-share', '# Browser sharing')
        calls = []
        def setup(route):
            calls.append(route.request.post_data_json)
            pending.update(ready)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(ready))
        self.page.route('**/api/sharing/setup', setup)
        self.go('/p/test/browser-enable-share')
        self.page.locator('[data-share-open]').click()
        self.page.locator('[data-sharing-enable]').wait_for()
        self.assertEqual(calls, [])
        submit = self.page.locator('[data-share-submit]')
        self.assertTrue(submit.is_disabled())
        title = self.page.locator('#share-create-form [name="title"]')
        title.fill('My public title')
        self.page.get_by_role('button', name='Enable internet sharing').click()
        self.page.locator('[data-sharing-status]').filter(has_text='Internet sharing is on.').wait_for()
        self.assertEqual(title.input_value(), 'My public title')
        self.assertTrue(submit.is_enabled())
        self.assertTrue(self.page.url.endswith('/p/test/browser-enable-share'))
        self.assertEqual(calls, [{'action': 'enable'}])

    def test_article_offers_install_or_admin_action_for_the_actual_blocker(self):
        pending = self.status_fixture(enabled=False, phase='not-installed', target=None, errorCode='TAILSCALE_MISSING')
        self.publish('browser-share-guidance', '# Browser sharing guidance')
        self.go('/p/test/browser-share-guidance')
        self.page.locator('[data-share-open]').click()
        self.page.get_by_role('link', name='Get Tailscale').wait_for()
        self.assertFalse(self.page.locator('[data-sharing-enable]').is_visible())
        self.assertTrue(self.page.get_by_role('button', name='Check again').is_visible())
        pending.update(phase='error', target='tailscale', errorCode='TAILSCALE_FUNNEL_POLICY')
        self.page.route('**/api/sharing/setup', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps(pending)))
        self.page.get_by_role('button', name='Check again').click()
        admin = self.page.get_by_role('link', name='Open Tailscale admin settings')
        admin.wait_for()
        self.assertEqual(admin.get_attribute('href'), 'https://login.tailscale.com/admin/acls')
        self.assertIn('allow Funnel for this device', self.page.locator('[data-sharing-status]').inner_text())
        self.assertFalse(self.page.locator('[data-sharing-install]').is_visible())

    def test_sign_in_returns_to_setup_without_enabling_sharing(self):
        pending = self.status_fixture(enabled=False, phase='login', errorCode='TAILSCALE_LOGIN', canConnect=True)
        calls = []
        def setup(route):
            action = route.request.post_data_json['action']
            calls.append(action)
            if action == 'connect':
                pending.update(canConnect=True, canRefreshLogin=True, authUrl='https://login.tailscale.com/a/test')
            elif action == 'refresh-login':
                pending.update(authUrl='https://login.tailscale.com/a/new')
            elif action == 'check':
                pending.update(phase='off', errorCode='', authUrl='', canConnect=False, canRefreshLogin=False)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(pending))
        self.page.route('**/api/sharing/setup', setup)
        self.go('/settings?section=access')
        self.page.get_by_role('button', name='Connect Tailscale').click()
        sign_in = self.page.get_by_role('link', name='Sign in to Tailscale')
        sign_in.wait_for()
        self.page.get_by_role('button', name='Get a new Tailscale sign-in link').click()
        self.page.locator('[data-sharing-auth][href$="/a/new"]').wait_for()
        sign_in.evaluate("(el) => { el.addEventListener('click', e => e.preventDefault(), {once:true}); el.click(); }")
        self.page.evaluate("window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))")
        self.page.get_by_role('button', name='Enable internet sharing').wait_for()
        self.assertEqual(calls, ['connect', 'refresh-login', 'check'])

    def test_stale_article_preserves_newer_shared_files_when_editing_permissions(self):
        self.status_fixture()
        self.publish('owner-stale-files', '# Old article bootstrap')
        expiry = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
        current = {'id': 'a' * 32, 'project': 'test', 'slug': 'owner-stale-files',
            'main': 'owner-stale-files.md', 'files': ['owner-stale-files.md', 'newly-shared.csv'],
            'title': 'Newer shared files', 'version': 2, 'mode': 'latest', 'allowPdf': True,
            'allowComments': True, 'expiresAt': expiry, 'status': 'active', 'revoked': False,
            'commentCount': 0, 'fileMetadata': [
                {'path': 'owner-stale-files.md', 'kind': 'md', 'size': 30},
                {'path': 'newly-shared.csv', 'kind': 'table', 'size': 20}]}
        saved = []
        self.page.route('**/api/shares?*', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps({'shares': [current], 'comments': [],
            'publicUrl': 'https://example.ts.net:8443'})))
        def save(route):
            body = route.request.post_data_json; saved.append(body); current.update(body)
            route.fulfill(status=200, content_type='application/json', body=json.dumps({'share': current}))
        self.page.route('**/api/shares/' + current['id'], save)
        self.go('/p/test/owner-stale-files')
        self.page.locator('[data-share-open]').click()
        self.page.locator('[data-share-tab="manage"]').click()
        self.page.locator('[data-share-action="edit"]').click()
        edit = self.page.locator('.share-owner-edit')
        self.assertEqual(edit.locator('[name="files"][value="newly-shared.csv"]').count(), 1)
        self.assertTrue(edit.locator('[name="files"][value="newly-shared.csv"]').is_checked())
        edit.locator('[name="allowComments"]').uncheck()
        edit.get_by_role('button', name='Save', exact=True).click()
        edit.wait_for(state='detached')
        self.assertEqual(saved[-1], {'action': 'update', 'allowComments': False, 'expected': {'allowComments': True}})
        self.assertEqual(current['files'], ['owner-stale-files.md', 'newly-shared.csv'])

    def test_sharing_editor_preserves_other_edits_and_refreshes_on_conflict(self):
        self.status_fixture()
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        config.write_text(json.dumps({**json.loads(original), 'sharing': {'enabled': True}}))
        self.publish('parallel-share-edit', '# Sharing test')
        share = self.post('/api/shares', {'project': 'test', 'slug': 'parallel-share-edit', 'title': 'Original title'})['share']
        api = '/api/shares/' + share['id']
        self.go('/settings?section=access')
        self.page.locator('.set-share-management summary').click()
        card = self.page.locator('[data-share-id="' + share['id'] + '"]')
        card.get_by_role('button', name='Edit share').click()
        edit = card.locator('.share-owner-edit')
        self.post(api, {'action': 'update', 'allowPdf': False, 'allowComments': False})
        edit.locator('[name=title]').fill('Renamed from old form')
        is_update = lambda r: r.url.endswith(api) and r.request.method == 'POST'
        with self.page.expect_response(is_update) as rename:
            edit.get_by_role('button', name='Save', exact=True).click()
        result = rename.value.json()['share']
        self.assertEqual(result['title'], 'Renamed from old form')
        self.assertFalse(result['allowPdf'])
        self.assertFalse(result['allowComments'])
        self.assertEqual(result['expiresAt'], share['expiresAt'])
        edit.wait_for(state='detached')

        card.get_by_role('button', name='Edit share').click()
        self.post(api, {'action': 'update', 'title': 'Newer title'})
        edit.locator('[name=title]').fill('Conflicting title')
        with self.page.expect_response(is_update) as conflict:
            edit.get_by_role('button', name='Save', exact=True).click()
        self.assertEqual(conflict.value.status, 409)
        self.page.get_by_text('This share changed.', exact=False).wait_for()
        self.assertEqual(edit.locator('[name=title]').input_value(), 'Conflicting title')
        edit.get_by_role('button', name='Cancel', exact=True).click()
        card.get_by_text('Newer title', exact=True).wait_for()

    def test_bulk_file_selection_counts_files_and_keeps_the_main_document(self):
        self.status_fixture()
        folder = self.tmp / 'owner-file-selection'; folder.mkdir()
        (folder / 'main.md').write_text('# Main')
        (folder / 'notes.md').write_text('# Notes')
        (folder / 'rows.csv').write_text('name,value\nA,1\n')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'owner-file-selection', '--json')
        self.go('/p/test/owner-file-selection')
        self.page.locator('[data-share-open]').click()
        form = self.page.locator('#share-create-form')
        self.assertEqual(form.locator('[name="files"]:checked').count(), 1)
        form.get_by_role('button', name='Select all files', exact=True).click()
        self.assertEqual(form.locator('[name="files"]:checked').count(), 3)
        self.assertIn('3 files selected', form.locator('[data-share-selected-count]').inner_text())
        form.get_by_role('button', name='Main document only', exact=True).click()
        checked = form.locator('[name="files"]:checked')
        self.assertEqual(checked.count(), 1)
        self.assertEqual(checked.get_attribute('value'), 'main.md')
        self.assertTrue(checked.is_disabled())
        self.assertIn('1 file selected', form.locator('[data-share-selected-count]').inner_text())

    def test_archive_guard_explains_active_shares_and_opens_stop_management(self):
        self.status_fixture()
        self.publish('owner-archive-warning', '# Shared document')
        current = {'id': 'a' * 32, 'project': 'test', 'slug': 'owner-archive-warning',
            'main': 'owner-archive-warning.md', 'files': ['owner-archive-warning.md'],
            'title': 'Active share', 'version': 1, 'mode': 'latest', 'allowPdf': True,
            'allowComments': True, 'expiresAt': (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
            'status': 'active', 'revoked': False, 'commentCount': 0,
            'fileMetadata': [{'path': 'owner-archive-warning.md', 'kind': 'md', 'size': 30}]}
        self.page.route('**/api/shares?*', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps({'shares': [current], 'comments': [],
            'publicUrl': 'https://example.ts.net:8443'})))
        self.go('/p/test/owner-archive-warning')
        self.assertEqual(self.page.evaluate('typeof window.mydashBeforeArchive'), 'function')
        self.page.evaluate('window.__archiveDecision=null; void window.mydashBeforeArchive().then(value=>window.__archiveDecision=value)')
        confirm = self.page.locator('[data-sharing-confirm][open]'); confirm.wait_for()
        self.assertIn('Archiving does not stop', confirm.inner_text())
        confirm.get_by_role('button', name='Cancel', exact=True).click()
        self.page.wait_for_function('window.__archiveDecision===false')
        self.page.evaluate('window.__archiveDecision=null; void window.mydashBeforeArchive().then(value=>window.__archiveDecision=value)')
        confirm.wait_for(); confirm.get_by_role('button', name='Manage and stop shares', exact=True).click()
        self.page.wait_for_function('window.__archiveDecision===false')
        self.page.locator('#share-owner-dialog[open] [data-share-manage]').wait_for(state='visible')
        self.assertTrue(self.page.locator('[data-share-action="revoke"]').is_visible())

    def test_archive_double_click_runs_one_confirmation_and_restores_button(self):
        self.status_fixture()
        self.publish('owner-archive-double', '# Shared document')
        current = {'id': 'a' * 32, 'project': 'test', 'slug': 'owner-archive-double',
            'main': 'owner-archive-double.md', 'files': ['owner-archive-double.md'],
            'title': 'Active share', 'version': 1, 'mode': 'latest', 'allowPdf': True,
            'allowComments': True, 'expiresAt': (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
            'status': 'active', 'revoked': False, 'commentCount': 0,
            'fileMetadata': [{'path': 'owner-archive-double.md', 'kind': 'md', 'size': 30}]}
        self.page.route('**/api/shares?*', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps({'shares': [current], 'comments': [],
            'publicUrl': 'https://example.ts.net:8443'})))
        posted = []
        def archive_request(route):
            posted.append(route.request.post_data_json)
            route.continue_()
        self.page.route('**/api/archive', archive_request)
        self.page.set_viewport_size({'width': 1440, 'height': 960})
        self.go('/p/test/owner-archive-double')
        self.page.evaluate('''() => {
            const original = window.mydashBeforeArchive;
            window.__archiveCalls = 0; window.__archiveReturns = 0;
            window.mydashBeforeArchive = async () => {
                window.__archiveCalls++;
                const answer = await original();
                window.__archiveReturns++;
                return answer;
            };
            window.__doubleArchive = () => {
                const button = document.querySelector('.arch-btn');
                button.click();
                button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            };
            window.__doubleArchive();
        }''')
        button = self.page.locator('.arch-btn')
        confirm = self.page.locator('[data-sharing-confirm][open]'); confirm.wait_for()
        self.assertEqual(self.page.evaluate('window.__archiveCalls'), 1)
        self.assertTrue(button.is_disabled())
        confirm.get_by_role('button', name='Cancel', exact=True).click()
        self.page.wait_for_function('!document.querySelector(".arch-btn").disabled')
        self.assertEqual(self.page.evaluate('window.__archiveReturns'), 1)
        self.assertIsNone(button.get_attribute('data-busy'))
        self.assertEqual(posted, [])

        self.page.evaluate('window.__doubleArchive()')
        confirm.wait_for()
        self.assertEqual(self.page.evaluate('window.__archiveCalls'), 2)
        confirm.get_by_role('button', name='Archive anyway', exact=True).click()
        self.page.wait_for_function('''() => {
            const button = document.querySelector('.arch-btn');
            return button.dataset.archived === '1' && !button.disabled;
        }''')
        self.assertEqual(self.page.evaluate('window.__archiveReturns'), 2)
        self.assertIsNone(button.get_attribute('data-busy'))
        self.assertEqual(posted, [{'id': 'test/owner-archive-double', 'archived': True}])
        button.click()
        self.page.wait_for_function('''() => {
            const button = document.querySelector('.arch-btn');
            return button.dataset.archived === '0' && !button.disabled;
        }''')
        self.assertEqual(len(posted), 2)
        self.assertEqual(posted[-1]['archived'], False)
        self.assertEqual(self.page.evaluate('window.__archiveCalls'), 2)


if __name__ == '__main__':
    names = [name for name in ShareOwnerUI.__dict__ if name.startswith('test_')]
    suite = unittest.TestSuite(ShareOwnerUI(name) for name in names)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
