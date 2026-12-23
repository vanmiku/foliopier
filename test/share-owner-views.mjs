import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MYDASH_LANG = 'en';
process.env.MYDASH_HOME = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'mydash-owner-views-'));
const { sharingButton, sharingItemPanel, sharingSettingsSection } = await import('../lib/share-owner-views.mjs');

test('share action is named and private bootstrap omits source and agent metadata', () => {
  assert.match(sharingButton(), /data-share-open/);
  const meta = { project: 'test', slug: 'sample', cwd: '/private/path', host: 'private-host', session: 'private-session' };
  const ver = { title: 'Title </script>', main: 'report.md', files: [{ path: 'report.md', kind: 'md', size: 10 }, { path: 'rows.csv', kind: 'table', size: 12 }, { path: '_private.json', kind: 'json', size: 4 }, { path: 'movie.zip', kind: 'binary', size: 100 }] };
  const html = sharingItemPanel(meta, ver, 'report.md');
  assert.match(html, /data-share-create/);
  assert.match(html, /data-share-manage/);
  assert.match(html, /rows\.csv/);
  for (const secret of ['/private/path', 'private-host', 'private-session', '_private.json', 'movie.zip']) assert.equal(html.includes(secret), false);
  assert.equal(html.includes('Title </script>'), false);
  const bootstrap = JSON.parse(html.match(/id="share-owner-data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(bootstrap.title, ver.title);
  const unusual = sharingItemPanel(meta, { ...ver, main: 'name<part>.md', files: [{ path: 'name<part>.md', kind: 'md', size: 1 }] }, 'name<part>.md');
  assert.equal(JSON.parse(unusual.match(/id="share-owner-data">([\s\S]*?)<\/script>/)[1]).main, 'name<part>.md');
});

test('any page that can be shared can be the main file, not only Markdown', () => {
  const meta = { project: 'test', slug: 'sample' };
  const boot = html => JSON.parse(html.match(/id="share-owner-data">([\s\S]*?)<\/script>/)[1]);
  const ver = { title: 'Numbers', main: 'deck.pptx', files: [
    { path: 'deck.pptx', kind: 'slides', size: 10, preview: '_preview/deck.pptx.pdf' },
    { path: 'rows.csv', kind: 'table', size: 12 }, { path: 'page.html', kind: 'html', size: 9 }, { path: 'clip.mp4', kind: 'video', size: 90 }] };
  // the page being read is what gets shared
  for (const rel of ['rows.csv', 'page.html', 'deck.pptx', 'clip.mp4']) {
    const html = sharingItemPanel(meta, ver, rel);
    assert.equal(boot(html).main, rel);
    assert.match(html, /id="share-create-form"/);
    assert.match(html, new RegExp(`value="${rel.replace('.', '\\.')}" checked disabled`));
  }
  // reading a page that cannot go out (an archive): the item's main file is offered instead
  const bundle = { path: 'bundle.zip', kind: 'binary', size: 5 };
  assert.equal(boot(sharingItemPanel(meta, { ...ver, files: [...ver.files, bundle] }, 'bundle.zip')).main, 'deck.pptx');
  // a deck without its PDF preview goes out only when ticked, so it is never the main file
  const bare = { ...ver, files: [{ ...ver.files[0], preview: undefined }, ...ver.files.slice(1)] };
  const bareHtml = sharingItemPanel(meta, bare, 'deck.pptx');
  assert.equal(boot(bareHtml).main, 'rows.csv');
  assert.match(bareHtml, /<input type="checkbox" name="files" value="deck\.pptx">/);
  // an item with only such a deck says why it cannot be shared on its own
  const onlyDeck = sharingItemPanel(meta, { ...bare, files: [bare.files[0]] }, 'deck.pptx');
  assert.doesNotMatch(onlyDeck, /share-create-form/);
  assert.match(onlyDeck, /Office files without a PDF preview can only be added/);
  // nothing to share: say so, and offer no form
  const none = sharingItemPanel(meta, { ...ver, main: 'bundle.zip', files: [bundle] }, 'bundle.zip');
  assert.equal(boot(none).main, '');
  assert.doesNotMatch(none, /share-create-form/);
  assert.match(none, /None of these files can be shared on the internet yet/);
});

test('settings includes a setup wizard and explicit irreversible shutdown explanation', () => {
  const html = sharingSettingsSection();
  assert.match(html, /id="internet-sharing"/);
  assert.match(html, /data-sharing-enable/);
  assert.match(html, /data-sharing-check/);
  assert.match(html, /data-sharing-disable/);
  assert.match(html, /data-sharing-return/);
  assert.match(html, /data-sharing-management/);
  assert.match(html, /data-sharing-confirm/);
  const lan = sharingSettingsSection({ lan: true });
  assert.match(lan, /trusted Tailscale address/);
  assert.doesNotMatch(lan, /data-sharing-(controls|enable|auth)/);
});
