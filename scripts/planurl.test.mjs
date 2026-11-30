import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = await readFile(new URL('../BlazorSemanticCompare/wwwroot/js/planurl.js', import.meta.url), 'utf8');
const api = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function setup(t, response, importResult = { success: true, resourceChanges: 2500 }) {
    const previousFetch = globalThis.fetch;
    const previousDotNet = globalThis.DotNet;
    const calls = [];
    const requests = [];
    const created = [];
    const disposed = [];
    globalThis.fetch = async (url, options) => {
        requests.push({ url, options });
        if (response instanceof Error) throw response;
        return response;
    };
    globalThis.DotNet = {
        createJSStreamReference(bytes) {
            const reference = { bytes };
            created.push(reference);
            return reference;
        },
        disposeJSObjectReference(reference) { disposed.push(reference); }
    };
    t.after(() => {
        globalThis.fetch = previousFetch;
        globalThis.DotNet = previousDotNet;
    });
    const dotNetRef = {
        async invokeMethodAsync(name, ...args) {
            calls.push({ name, args });
            if (name === 'CompletePlanUrl') {
                if (importResult instanceof Error) throw importResult;
                return importResult;
            }
        }
    };
    return { dotNetRef, calls, requests, created, disposed };
}

test('2 MB Unicode plan uses one import invocation, not a round trip per text chunk', async t => {
    const plan = JSON.stringify({
        format_version: '1.2', resource_changes: [], padding: '😀\\"'.repeat(200_000)
    });
    const response = new Response(plan);
    const state = setup(t, response);
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost:8765/big.json', 'big');
    assert.deepEqual(state.calls.map(call => call.name), ['CompletePlanUrl']);
    assert.equal(state.calls[0].args[1], 'big');
    assert.equal(new TextDecoder().decode(state.created[0].bytes), plan);
    assert.deepEqual(state.disposed, state.created);
    assert.equal(state.requests[0].options.credentials, 'omit');
    assert.equal(state.requests[0].options.cache, 'no-store');
    assert.equal(state.requests[0].options.redirect, 'error');
    assert.ok(state.requests[0].options.signal instanceof AbortSignal);
});

test('only loopback HTTP(S) sources are fetched', async t => {
    const state = setup(t, new Response('{}'));
    for (const url of [
        'not a URL', 'file:///plan.json', 'https://example.com/plan.json',
        'http://localhost.example.com/plan.json', 'http://192.168.1.1/plan.json'
    ]) {
        await api.loadPlanFromUrl(state.dotNetRef, url);
        assert.equal(state.calls.at(-1).name, 'ReportPlanUrlError');
    }
    assert.equal(state.requests.length, 0);
    assert.equal(state.created.length, 0);
});

test('local host variants remain supported and omitted labels are empty', async t => {
    const state = setup(t, { ok: true, headers: new Headers(), arrayBuffer: async () => new TextEncoder().encode('{}').buffer });
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'ledger.localhost']) {
        await api.loadPlanFromUrl(state.dotNetRef, `http://${host}/plan.json`);
    }
    assert.equal(state.requests.length, 4);
    assert.ok(state.calls.every(call => call.name === 'CompletePlanUrl' && call.args[1] === ''));
    assert.deepEqual(state.disposed, state.created);
});

test('HTTP and fetch errors are shown without starting an import', async t => {
    const state = setup(t, new Response('{"error":"Missing plan"}', { status: 404 }));
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/plan.json');
    assert.match(state.calls[0].args[0], /HTTP 404 - Missing plan/);
    globalThis.fetch = async () => { throw new Error('Network unavailable'); };
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/plan.json');
    assert.equal(state.calls[1].args[0], 'Network unavailable');
    assert.equal(state.created.length, 0);
});

test('empty and oversized buffers are rejected before interop', async t => {
    const state = setup(t, new Response(''));
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/empty.json');
    assert.match(state.calls.at(-1).args[0], /empty/);
    globalThis.fetch = async () => ({
        ok: true, headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(20_000_001)
    });
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/large.json');
    assert.match(state.calls.at(-1).args[0], /20 MB/);
    assert.equal(state.created.length, 0);
});

test('oversized Content-Length rejects the download body early', async t => {
    const state = setup(t, {
        ok: true, headers: new Headers({ 'Content-Length': '20000001' }),
        arrayBuffer() { assert.fail('Should not read the oversized body'); }
    });
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/large.json');
    assert.match(state.calls.at(-1).args[0], /20 MB/);
    assert.equal(state.created.length, 0);
});

test('server validation errors and disconnects release the stream reference', async t => {
    const state = setup(t, new Response('{}'), { success: false, error: 'Invalid Terraform plan' });
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/plan.json');
    assert.deepEqual(state.calls.map(call => call.name), ['CompletePlanUrl', 'ReportPlanUrlError']);
    assert.equal(state.calls[1].args[0], 'Invalid Terraform plan');
    assert.deepEqual(state.disposed, state.created);
});

test('failed import invocation also releases the browser buffer', async t => {
    const state = setup(t, new Response('{}'), new Error('Disconnected'));
    await api.loadPlanFromUrl(state.dotNetRef, 'http://localhost/plan.json');
    assert.equal(state.calls.at(-1).args[0], 'Disconnected');
    assert.deepEqual(state.disposed, state.created);
});
