const assert = require('node:assert/strict');
const { setMaxListeners } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const pageDirectory = path.resolve(__dirname, '../../guide-content/3763B427-3A3F-55E4-A9E2-0C9A1DB6BEE4');
const addonID = '1C974AAE-D374-4254-B232-045151449537';

class TestElement extends EventTarget {
  constructor(tagName) {
    super();
    setMaxListeners(0, this);
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.classList = new Set();
    this.style = {};
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.innerText = '';
    this.files = [];
    this.valueAsDate = null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    if (this.tagName === 'select' && this.children.length === 1) this.value = child.value;
    return child;
  }

  insertBefore(child, reference) {
    child.parentNode = this;
    this.children.splice(this.children.indexOf(reference), 0, child);
  }

  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }

  getElementsByTagName(tagName) {
    return this.children.flatMap(child => [
      ...(child.tagName === tagName ? [child] : []),
      ...child.getElementsByTagName(tagName),
    ]);
  }

  get options() { return this.children; }
  get selectedIndex() { return this.children.findIndex(child => child.value === this.value); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  reportValidity() { return !this.required || this.value !== ''; }
  focus() { this.focused = true; }
}

function renderPage(html) {
  const roots = [
    'addon-submission-form', 'addon-submit-button', 'addon-submission-status',
    'addon-submission-progress', 'error-information-text', 'github-sign-in-button-button',
  ].map(id => Object.assign(new TestElement('div'), { id }));
  function find(elements, id) {
    for (const element of elements) {
      if (element.id === id) return element;
      const child = find(element.children, id);
      if (child) return child;
    }
    return null;
  }
  const document = {
    createElement: tagName => new TestElement(tagName),
    createElementNS: (namespace, tagName) => new TestElement(tagName),
    createTextNode: text => Object.assign(new TestElement('#text'), { innerText: text }),
    getElementById: id => find(roots, id),
  };
  const archives = [];
  class TestZip {
    constructor() {
      this.files = {};
      archives.push(this.files);
    }
    file(name, contents) { this.files[name] = contents; }
    async generateAsync() { return new Blob(); }
  }
  const context = vm.createContext({
    document, CelestiaCloudKitManager: {}, JSZip: TestZip, crypto: require('node:crypto').webcrypto,
    prompt: () => 'Test', console: { error() {} },
    fetch: async () => ({ ok: true, json: async () => ({ uploadUrl: 'upload', downloadUrl: 'download' }) }),
    XMLHttpRequest: class {
      upload = {};
      open() {}
      setRequestHeader() {}
      send() { this.status = 201; this.onload(); }
    },
  });
  for (const [, source] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const script = new vm.Script(source);
    if (source.includes('CelestiaCloudKitManager.page =') || source.includes('GitHubManager = {}')) {
      script.runInContext(context);
    }
  }
  context.GitHubManager.accessToken = 'test';
  context.GitHubManager.octokit = { createPullRequest: async () => ({ data: { number: 42 } }) };
  context.CelestiaCloudKitManager.onDataFetched([
    { name: 'None', id: '' }, { name: 'Test category', id: 'test-category' },
  ]);
  const get = id => document.getElementById(id);
  return {
    context,
    get,
    archives,
    mode(value) {
      get('submission-mode').value = value;
      get('submission-mode').dispatchEvent(new Event('change'));
    },
    toggle(id, checked = true) {
      get(id).checked = checked;
      get(id).dispatchEvent(new Event('change'));
    },
    submit() { return get('addon-submit-button').onclick(); },
    addItem(id, value) {
      get(id + '-plus').onclick();
      const container = get(id);
      const row = container.children[container.children.length - 2];
      row.children[0].value = value;
    },
  };
}

for (const locale of fs.readdirSync(pageDirectory)) {
  const page = path.join(pageDirectory, locale, 'data.html');
  if (!fs.existsSync(page)) continue;
  const render = () => renderPage(fs.readFileSync(page, 'utf8'));

  test(`${locale}: failed and cancelled PRs allow retry, success links to the PR`, async () => {
    const { context, get, mode, submit } = render();
    mode('create');
    const button = get('addon-submit-button');
    const status = get('addon-submission-status');
    const error = get('error-information-text');
    const client = context.GitHubManager.octokit;
    const create = client.createPullRequest;
    client.createPullRequest = async () => { throw new Error('GitHub rejected the request'); };
    await submit();
    assert.equal(error.innerText, 'GitHub rejected the request');
    assert.equal(status.style.display, 'none');
    assert.equal(button.disabled, false);
    client.createPullRequest = async () => null;
    await submit();
    assert.equal(error.style.display, 'block');
    assert.equal(button.disabled, false);
    client.createPullRequest = create;
    context.prompt = () => null;
    await submit();
    assert.equal(error.style.display, 'none');
    assert.equal(button.disabled, false);
    context.prompt = () => 'Test';
    await submit();
    assert.match(status.innerHTML, /celestia-addon-validator\/pull\/42"/);
    assert.equal(button.disabled, true);
  });

  test(`${locale}: version dropdowns omit None and export selected bounds`, async () => {
    const { get, mode, submit, archives } = render();
    mode('create');
    for (const bound of ['min', 'max']) {
      const field = get(`submission-${bound}-version`);
      assert.equal(field.tagName, 'select');
      assert.equal(field.value, 'none');
      assert.deepEqual(field.options.map(option => option.value), ['none', '261200']);
      assert.equal(field.options[1].innerText, '26.12.0');
      assert.notEqual(field.required, true);
      if (locale === 'en') {
        assert.doesNotMatch(get(`submission-${bound}-version-label`).children[0].innerText, /Optional/);
        assert.doesNotMatch(get(`submission-${bound}-version-hint`).innerText, /Optional|unchanged/);
        assert.match(get(`submission-${bound}-version-hint`).innerText, /None if it is unknown or no specific Celestia version is required/);
      }
      assert.ok(get(`submission-${bound}-version-hint`).innerText.length > 0);
    }
    await submit();
    assert.deepEqual(archives[0], {});
    get('submission-min-version').value = '261200';
    await submit();
    assert.deepEqual(archives[1], { 'min_version.txt': '261200' });
    get('submission-max-version').value = '261200';
    await submit();
    assert.deepEqual(archives[2], { 'min_version.txt': '261200', 'max_version.txt': '261200' });
    get('submission-min-version').value = 'none';
    await submit();
    assert.deepEqual(archives[3], { 'max_version.txt': '261200' });
  });

  test(`${locale}: version updates require opt-in and removal omits both bounds`, async () => {
    const { get, mode, toggle, submit, archives } = render();
    mode('update');
    get('submission-id-requirement').value = addonID;
    for (const bound of ['min', 'max']) {
      assert.equal(get(`submission-${bound}-version-fields`).disabled, true);
      get(`submission-${bound}-version`).value = '261200';
    }
    await submit();
    assert.deepEqual(archives[0], { 'id_requirement.txt': addonID });
    toggle('submission-min-version-change');
    await submit();
    assert.deepEqual(archives[1], { 'id_requirement.txt': addonID, 'min_version.txt': '261200' });
    toggle('submission-max-version-change');
    get('submission-min-version').value = 'none';
    await submit();
    assert.deepEqual(archives[2], {
      'id_requirement.txt': addonID, 'remove_min_version.txt': 'remove', 'max_version.txt': '261200',
    });
    get('submission-min-version').value = '261200';
    mode('remove');
    await submit();
    assert.deepEqual(archives[3], { 'category.txt': 'remove', 'id_requirement.txt': addonID });
  });

  test(`${locale}: opting into None removes either or both version requirements`, async () => {
    const { get, mode, toggle, submit, archives } = render();
    mode('update');
    get('submission-id-requirement').value = addonID;
    toggle('submission-min-version-change');
    if (locale === 'en') {
      assert.equal(get('submission-min-version-hint').innerText,
        'Select a Celestia version requirement. None removes the existing requirement.');
    }
    await submit();
    assert.deepEqual(archives[0], { 'id_requirement.txt': addonID, 'remove_min_version.txt': 'remove' });
    toggle('submission-max-version-change');
    await submit();
    assert.deepEqual(archives[1], {
      'id_requirement.txt': addonID, 'remove_min_version.txt': 'remove', 'remove_max_version.txt': 'remove',
    });
    toggle('submission-min-version-change', false);
    await submit();
    assert.deepEqual(archives[2], { 'id_requirement.txt': addonID, 'remove_max_version.txt': 'remove' });
  });

  test(`${locale}: version range validation compares enabled bounds before ZIP generation`, async () => {
    const { get, mode, toggle, submit, archives } = render();
    mode('update');
    get('submission-id-requirement').value = addonID;
    const min = get('submission-min-version');
    const max = get('submission-max-version');
    // Simulate adding a later supported version to the dropdown.
    min.appendChild(Object.assign(new TestElement('option'), { value: '261201' }));
    min.value = '261201';
    max.value = '261200';
    toggle('submission-min-version-change');
    toggle('submission-max-version-change');
    await submit();
    assert.equal(archives.length, 0);
    assert.equal(get('error-information-text').style.display, 'block');
    assert.ok(get('error-information-text').innerText.length > 0);
    assert.equal(max.focused, true);
    toggle('submission-max-version-change', false);
    await submit();
    assert.deepEqual(archives[0], { 'id_requirement.txt': addonID, 'min_version.txt': '261201' });
  });

  test(`${locale}: submission type is the first step`, async () => {
    const { get, submit, archives } = render();
    assert.ok(get('addon-submission-form').children[0].children.includes(get('submission-mode')));
    assert.equal(get('submission-mode').value, '');
    assert.equal(get('submission-mode-hint').getAttribute('aria-live'), 'polite');
    assert.ok(get('addon-submission-form').children.slice(1).every(group => group.hidden));
    await submit();
    assert.equal(archives.length, 0);
    assert.equal(get('submission-remove'), null);
  });

  test(`${locale}: update fields require explicit opt-in`, async () => {
    const { get, mode, toggle, submit, archives } = render();
    mode('update');
    assert.equal(get('submission-id-requirement-fields').disabled, false);
    assert.equal(get('submission-id-requirement-fields').hidden, false);
    assert.equal(get('submission-id-requirement').required, true);
    if (locale === 'en') assert.equal(get('submission-id-requirement-label').innerText, 'ID:');
    assert.equal(get('submission-id-requirement-change'), null);
    assert.equal(get('submission-type-group').hidden, true);
    for (const key of ['title', 'category', 'authors', 'original-publish-time', 'original-url',
      'dependencies', 'rank', 'description', 'demo-object-name', 'main-script-name', 'cover-image', 'addon']) {
      assert.equal(get(`submission-${key}-group`).hidden, false, key);
      assert.equal(get(`submission-${key}-fields`).disabled, true, key);
      assert.equal(get(`submission-${key}-fields`).hidden, true, key);
      assert.equal(get(`submission-${key}-fields`).style.display, 'none', key);
      const change = get(`submission-${key}-change`);
      assert.equal(change.checked, false);
      assert.equal(change.parentNode.hidden, false);
      assert.equal(change.disabled, false);
      assert.equal(change.getAttribute('role'), 'switch');
      assert.equal(change.getAttribute('aria-controls'), `submission-${key}-fields`);
      assert.ok(get(`submission-${key}-hint`).innerText.length > 0);
    }
    get('submission-id-requirement').value = addonID;
    get('submission-title').value = 'New title';
    get('submission-description').value = 'Do not submit';
    get('submission-category').value = 'test-category';
    get('submission-cover-image').files = ['stale-cover.jpg'];
    get('submission-addon').files = ['stale-addon.zip'];
    get('submission-original-publish-time').valueAsDate = new Date('2020-01-02T00:00:00Z');
    get('submission-rank').value = '42';
    toggle('submission-title-change');
    assert.equal(get('submission-title-fields').disabled, false);
    assert.equal(get('submission-title-fields').hidden, false);
    assert.equal(get('submission-title-fields').style.display, '');
    if (locale === 'en') {
      assert.equal(get('submission-title-hint').innerText, 'Enter the new title.');
      assert.equal(get('submission-category-hint').innerText, 'Choose the new category.');
      assert.equal(get('submission-main-script-name-hint').innerText, 'Relative path to the main script file, using "/" as the separator (e.g. scripts/main.celx).');
      assert.doesNotMatch(get('submission-cover-image-hint').innerText, /Enable|disabled/);
    }
    await submit();
    assert.deepEqual(archives[0], { 'id_requirement.txt': addonID, 'title.txt': 'New title' });
    toggle('submission-title-change', false);
    assert.equal(get('submission-title').value, 'New title');
    assert.equal(get('submission-title-fields').disabled, true);
    assert.equal(get('submission-title-fields').hidden, true);
    assert.equal(get('submission-title-fields').style.display, 'none');
    await submit();
    assert.deepEqual(archives[1], { 'id_requirement.txt': addonID });
  });

  test(`${locale}: opted-in field types retain their upload formats`, async () => {
    const { get, mode, toggle, submit, archives, addItem } = render();
    mode('update');
    get('submission-id-requirement').value = addonID;
    for (const key of ['authors', 'dependencies', 'category', 'original-publish-time', 'rank', 'cover-image', 'addon', 'main-script-name']) {
      toggle(`submission-${key}-change`);
    }
    addItem('submission-authors', 'First author');
    addItem('submission-authors', 'Second author');
    addItem('submission-dependencies', addonID);
    get('submission-category').value = 'test-category';
    get('submission-original-publish-time').valueAsDate = new Date('2020-01-02T00:00:00Z');
    get('submission-rank').value = '0';
    get('submission-cover-image').files = ['cover.jpg'];
    get('submission-addon').files = ['addon.zip'];
    get('submission-main-script-name').value = 'scripts/main.celx';
    await submit();
    assert.deepEqual(archives[0], {
      'id_requirement.txt': addonID, 'authors.txt': 'First author\nSecond author',
      'dependencies.txt': addonID, 'category.txt': 'test-category',
      'original_publish_time.txt': '2020/01/02 00:00:00', 'rank.txt': '0',
      'cover_image.jpg': 'cover.jpg', 'addon.zip': 'addon.zip', 'main_script_name.txt': 'scripts/main.celx',
    });
  });

  test(`${locale}: removal shows and submits only the ID`, async () => {
    const { get, mode, toggle, submit, archives, addItem } = render();
    mode('create');
    get('submission-title').value = 'Stale title';
    get('submission-category').value = 'test-category';
    get('submission-type').value = 'script';
    addItem('submission-authors', 'Stale author');
    toggle('submission-rich-description');
    get('submission-rich-description-base').value = '<p>Stale description</p>';
    mode('remove');
    get('submission-id-requirement').value = ` ${addonID} `;
    const groups = get('addon-submission-form').children.slice(1).filter(group => !group.hidden);
    assert.deepEqual(groups.map(group => group.id), ['submission-id-requirement-group']);
    assert.equal(get('submission-id-requirement-fields').disabled, false);
    assert.equal(get('submission-id-requirement-fields').hidden, false);
    assert.equal(get('submission-id-requirement').required, true);
    if (locale === 'en') {
      assert.equal(get('submission-id-requirement-label').innerText, 'ID:');
      assert.match(get('submission-id-requirement-hint').innerText, /remove/);
      assert.doesNotMatch(get('submission-id-requirement-hint').innerText, /update|creat/i);
    }
    await submit();
    assert.deepEqual(archives[0], { 'category.txt': 'remove', 'id_requirement.txt': addonID });
  });

  test(`${locale}: update and removal reject incomplete IDs before generating a ZIP`, async () => {
    const { get, mode, submit, archives } = render();
    for (const selectedMode of ['update', 'remove']) {
      mode(selectedMode);
      for (const id of ['', addonID.slice(0, -1), addonID + '0']) {
        get('submission-id-requirement').value = id;
        await submit();
        assert.equal(archives.length, 0);
        assert.equal(get('error-information-text').style.display, 'block');
        assert.ok(get('error-information-text').innerText.length > 0);
      }
    }
  });

  test(`${locale}: creation enables fields and hides update-only controls`, async () => {
    const { get, mode, submit, archives, addItem } = render();
    mode('create');
    assert.equal(get('submission-id-requirement').required, false);
    if (locale === 'en') assert.equal(get('submission-id-requirement-label').innerText, 'ID Prefix:');
    assert.equal(get('submission-type-group').hidden, false);
    assert.equal(get('submission-type').value, 'none');
    assert.equal(get('submission-demo-object-name-group').hidden, true);
    assert.equal(get('submission-main-script-name-group').hidden, true);
    assert.equal(get('submission-remove-dependencies-group').hidden, true);
    assert.equal(get('submission-remove-rich-description-group').hidden, true);
    for (const key of ['title', 'category', 'authors', 'original-publish-time', 'original-url',
      'dependencies', 'rank', 'description', 'cover-image', 'addon']) {
      assert.equal(get(`submission-${key}-fields`).disabled, false);
      assert.equal(get(`submission-${key}-fields`).hidden, false);
      assert.equal(get(`submission-${key}-change`).parentNode.hidden, true);
    }
    get('submission-title').value = 'New add-on';
    get('submission-category').value = 'test-category';
    get('submission-type').value = 'addon';
    get('submission-type').dispatchEvent(new Event('change'));
    assert.equal(get('submission-demo-object-name-group').hidden, false);
    assert.equal(get('submission-main-script-name-group').hidden, true);
    get('submission-type').value = 'script';
    get('submission-type').dispatchEvent(new Event('change'));
    assert.equal(get('submission-demo-object-name-group').hidden, true);
    assert.equal(get('submission-main-script-name-group').hidden, false);
    if (locale === 'en') assert.equal(get('submission-main-script-name-hint').innerText, 'Optional. Relative path to the main script file, using "/" as the separator (e.g. scripts/main.celx).');
    get('submission-main-script-name').value = 'scripts/main.celx';
    get('submission-demo-object-name').value = 'Sol/Earth';
    get('submission-type').value = 'none';
    get('submission-type').dispatchEvent(new Event('change'));
    for (const key of ['demo-object-name', 'main-script-name']) {
      assert.equal(get(`submission-${key}-group`).hidden, true);
      assert.equal(get(`submission-${key}-fields`).disabled, true);
    }
    get('submission-type').value = 'script';
    get('submission-type').dispatchEvent(new Event('change'));
    assert.equal(get('submission-main-script-name').value, 'scripts/main.celx');
    addItem('submission-authors', 'Author');
    get('submission-description').value = 'Description';
    get('submission-cover-image').files = ['cover.jpg'];
    get('submission-addon').files = ['addon.zip'];
    await submit();
    assert.deepEqual(archives[0], {
      'title.txt': 'New add-on', 'category.txt': 'test-category', 'type.txt': 'script',
      'authors.txt': 'Author', 'description.txt': 'Description', 'main_script_name.txt': 'scripts/main.celx',
      'cover_image.jpg': 'cover.jpg', 'addon.zip': 'addon.zip',
    });
    if (locale === 'en') assert.match(get('submission-id-requirement-hint').innerText, /first few characters/);
    get('submission-id-requirement').value = 'ABC';
    await submit();
    assert.deepEqual(archives[1], { ...archives[0], 'id_requirement.txt': 'ABC' });
    get('submission-id-requirement').value = ' 0123ABCD ';
    await submit();
    assert.deepEqual(archives[2], { ...archives[0], 'id_requirement.txt': '0123ABCD' });
  });

  test(`${locale}: creation rejects full IDs and invalid prefixes`, async () => {
    const { get, mode, submit, archives } = render();
    mode('update');
    get('submission-id-requirement').value = addonID;
    mode('create');
    for (const prefix of [addonID, '012345678', 'XYZ', 'abc', 'AB-CD']) {
      get('submission-id-requirement').value = prefix;
      await submit();
      assert.equal(archives.length, 0, `Unexpected creation archive for ${prefix}`);
      assert.equal(get('error-information-text').style.display, 'block');
      assert.ok(get('error-information-text').innerText.length > 0);
    }
  });

  test(`${locale}: switching modes preserves values but resets update opt-ins`, async () => {
    const { get, mode, toggle, submit, archives, addItem } = render();
    mode('create');
    const creationIDLabel = get('submission-id-requirement-label').innerText;
    get('submission-title').value = 'Keep draft';
    get('submission-type').value = 'script';
    get('submission-addon').files = ['draft.zip'];
    addItem('submission-authors', 'Draft author');
    mode('update');
    assert.notEqual(get('submission-id-requirement-label').innerText, creationIDLabel);
    get('submission-id-requirement').value = addonID;
    assert.equal(get('submission-title').value, 'Keep draft');
    assert.equal(get('submission-title-fields').disabled, true);
    assert.equal(get('submission-title-fields').hidden, true);
    toggle('submission-title-change');
    toggle('submission-remove-dependencies');
    mode('remove');
    mode('update');
    assert.equal(get('submission-title-change').checked, false);
    assert.equal(get('submission-title-fields').hidden, true);
    assert.equal(get('submission-remove-dependencies').checked, false);
    assert.equal(get('submission-title').value, 'Keep draft');
    await submit();
    assert.deepEqual(archives[0], { 'id_requirement.txt': addonID });
  });

  test(`${locale}: removal switches exclude replacement dependencies and rich description`, async () => {
    const { get, mode, toggle, submit, archives, addItem } = render();
    mode('create');
    const creationLabel = get('submission-rich-description-label').innerText;
    mode('update');
    assert.notEqual(get('submission-rich-description-label').innerText, creationLabel);
    if (locale === 'en') assert.equal(get('submission-rich-description-label').innerText, 'Change Rich Description:');
    get('submission-id-requirement').value = addonID;
    toggle('submission-dependencies-change');
    addItem('submission-dependencies', addonID);
    toggle('submission-rich-description');
    assert.equal(get('submission-rich-description-base-group').hidden, false);
    assert.equal(get('submission-rich-description-base-fields').disabled, false);
    get('submission-rich-description-base').value = '<p>Replacement</p>';
    get('submission-rich-description-cover-image').files = ['rich.jpg'];
    get('submission-rich-description-additional-leading').value = '<p>Leading</p>';
    addItem('submission-rich-description-notes', 'Note');
    await submit();
    assert.equal(archives[0]['rich_description/base.txt'], '<p>Replacement</p>');
    assert.equal(archives[0]['rich_description/cover_image.jpg'], 'rich.jpg');
    assert.equal(archives[0]['rich_description/additional_leading.html'], '<p>Leading</p>');
    assert.equal(archives[0]['rich_description/notes.txt'], 'Note');
    toggle('submission-remove-dependencies');
    toggle('submission-remove-rich-description');
    assert.equal(get('submission-dependencies-group').hidden, true);
    assert.equal(get('submission-rich-description-group').hidden, true);
    assert.equal(get('submission-rich-description-base-group').hidden, true);
    await submit();
    assert.deepEqual(archives[1], {
      'id_requirement.txt': addonID, 'remove_dependencies.txt': 'remove',
      'remove_rich_description.txt': 'remove',
    });
    mode('create');
    assert.equal(get('submission-dependencies-group').hidden, false);
    if (locale === 'en') assert.equal(get('submission-id-requirement-label').innerText, 'ID Prefix:');
    assert.equal(get('submission-rich-description-group').hidden, false);
    assert.equal(get('submission-rich-description-label').innerText, creationLabel);
    assert.equal(get('submission-rich-description-base-group').hidden, true);
  });
}
