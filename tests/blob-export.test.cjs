const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const shim = readFileSync(path.join(__dirname, '../app/src/main/assets/gdnext-shim.js'), 'utf8');

function loadShim() {
    const exports = [];
    const dataNames = [];
    const errors = [];
    let onDocumentClick;

    class Anchor {
        constructor(href, download = null) {
            this.href = href;
            this.download = download;
            this.clicks = 0;
        }

        click() { this.clicks++; }
        getAttribute(name) { return this[name]; }
        hasAttribute(name) { return this.getAttribute(name) !== null; }
    }

    class DataUrlReader {
        async readAsDataURL(blob) {
            const bytes = Buffer.from(await blob.arrayBuffer());
            this.result = 'data:' + blob.type + ';base64,' + bytes.toString('base64');
            this.onload();
        }
    }

    const window = {
        GardendlessBridge: {
            appDataRoot: () => '/data/files',
            exportBlob: (name, type, data) => exports.push({ name, type, bytes: Buffer.from(data, 'base64') }),
            setExportName: (name) => dataNames.push(name),
        },
        __TAURI_INTERNALS__: { invoke: async () => null },
    };
    vm.runInNewContext(shim, {
        window,
        document: {
            addEventListener(type, handler) {
                if (type === 'click') onDocumentClick = handler;
            },
        },
        console: { log() {}, info() {}, error: (...args) => errors.push(args) },
        Document: class {},
        Element: class {},
        HTMLAnchorElement: Anchor,
        FileReader: DataUrlReader,
        fetch,
        setTimeout() {},
    });
    return { Anchor, onDocumentClick, exports, dataNames, errors };
}

test('exports the v0.16.31 click/revoke sequence with the original JSON bytes', async () => {
    const { Anchor, exports, errors } = loadShim();
    const json = JSON.stringify({ name: '测试🌱', data: [0, 1] }, null, '\t');
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = new Anchor(url, '测试🌱(v0.16.31).json');

    link.click();
    URL.revokeObjectURL(url);

    assert.equal(link.clicks, 0);
    await waitForExport(exports);
    assert.deepEqual(errors, []);
    assert.deepEqual(exports, [{
        name: '测试🌱(v0.16.31).json',
        type: 'application/json',
        bytes: Buffer.from(json),
    }]);
});

test('forwards binary bytes for a connected download link and prevents the default action', async () => {
    const { Anchor, onDocumentClick, exports } = loadShim();
    const bytes = Buffer.from([0, 255, 128, 195, 10, 0]);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = new Anchor(url, 'archive.bin');
    const event = {
        target: { closest: () => link },
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
    };

    onDocumentClick(event);
    URL.revokeObjectURL(url);

    assert.equal(event.defaultPrevented, true);
    await waitForExport(exports);
    assert.deepEqual(exports, [{ name: 'archive.bin', type: 'application/octet-stream', bytes }]);
});

test('keeps data download names and ordinary links on their existing paths', () => {
    const { Anchor, exports, dataNames } = loadShim();
    const data = new Anchor('data:application/json,%7B%7D', 'old.json');
    const normal = new Anchor('blob:https://example.com/id');

    data.click();
    normal.click();

    assert.deepEqual(dataNames, ['old.json']);
    assert.equal(data.clicks, 1);
    assert.equal(normal.clicks, 1);
    assert.deepEqual(exports, []);
});

async function waitForExport(exports) {
    for (let attempt = 0; attempt < 50 && exports.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}
