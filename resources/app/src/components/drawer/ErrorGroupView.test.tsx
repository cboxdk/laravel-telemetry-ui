import { useState } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { ErrorGroupData } from '../../api/types';
import { renderAt } from '../../test/render';
import { ErrorGroupView } from './ErrorGroupView';
import { ErrorOccurrences } from './ErrorOccurrences';

afterEach(() => vi.unstubAllGlobals());

function record(i: number): ErrorGroupData['occurrences'][number] {
    return {
        nano: 1735689600000000000 - i * 1e9, timestampNano: String(1735689600000000000 - i * 1e9),
        at: `01/01 00:00:${i}`, traceId: `trace-${i}`, service: 'checkout', message: `Failed call ${i}`, user: '', frontend: false,
        detail: { type: 'ConnectException', message: `Failed call ${i}`, file: `app/Call${i}.php`, line: 42,
            stacktrace: `#0 app/Call${i}.php(42): send${i}()`, source: `> 42| send${i}();`, host: `worker-${i}`, environment: 'production', release: `rollout-${i}` },
        attributes: { url_full: `https://api-${i}.test/charge`, service_version: `sha-${i}`, exception_chain: JSON.stringify({ version: 1, exceptions: [{ type: `Cause${i}`, message: `Cause message ${i}`, code: 0, frames: [], frames_omitted: 0 }], truncated: false, fields_omitted: 0 }) },
    };
}

function report(items: ErrorGroupData['occurrences']): ErrorGroupData {
    return { group: 'group-a', occurrences: items, detail: items[0]?.detail ?? null,
        stats: items.length ? { count: items.length, sampled: true, firstSeen: '1h ago', lastSeen: 'now', source: 'backend', users: 0 } : null,
        request: { traceId: 'latest-trace', origin: '', method: 'POST', route: '/latest-only', status: '500', user: '' },
        suspect: null, releases: [], lookbackDays: 30, canCreateIssue: false, tracker: null, draft: null, llm: 'group snapshot' };
}

it('selects beyond the first twenty records and keeps context, source, stack and links on that record', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json(report(Array.from({ length: 23 }, (_, i) => record(i)))))));
    await renderAt(<ErrorGroupView group="group-a" />);
    expect(await screen.findByRole('heading', { name: 'Occurrence 1 of 23 loaded' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous occurrence' })).toBeDisabled();
    expect(screen.queryByText('/latest-only')).not.toBeInTheDocument();
    expect(screen.getByText(/result limit was reached/)).toBeInTheDocument();
    await user.click(screen.getByText('Choose occurrence'));
    const last = screen.getByRole('button', { name: /23\. .*worker-22/ });
    last.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Occurrence 23 of 23 loaded' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next occurrence' })).toBeDisabled();
    const selected = within(screen.getByRole('article', { name: 'Selected occurrence' }));
    expect(selected.getByText('https://api-22.test/charge')).toBeInTheDocument();
    expect(selected.getByText('worker-22')).toBeInTheDocument();
    expect(selected.getByText('sha-22')).toBeInTheDocument();
    expect(selected.getByText('rollout-22')).toBeInTheDocument();
    expect(selected.getByText(/> 42\| send22/)).toBeInTheDocument();
    expect(selected.getByRole('link', { name: 'Open trace →' })).toHaveAttribute('href', expect.stringContaining('trace-22'));
    expect(selected.queryByText('https://api-0.test/charge')).not.toBeInTheDocument();
    expect(selected.getByText('Cause22')).toBeVisible();
    expect(selected.getByText('Cause message 22')).toBeVisible();
    await user.click(selected.getByText('Recorded text stacktrace'));
    expect(selected.getByText('send22()')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Previous occurrence' }));
    expect(screen.getByRole('heading', { name: 'Occurrence 22 of 23 loaded' })).toBeInTheDocument();
    expect(within(screen.getByRole('article')).getByText('worker-21')).toBeInTheDocument();
});

it('does not borrow missing data, invent a trace, or mistake deployment identity for a version', async () => {
    const user = userEvent.setup();
    const sparse = record(1);
    sparse.traceId = '';
    sparse.attributes = { exception_chain: 'incomplete {chain' };
    sparse.detail = { ...sparse.detail, host: '', stacktrace: '', source: '', file: '' };
    await renderAt(<ErrorOccurrences items={[record(0), sparse]} lookbackDays={30} sampled={false} />);
    await user.click(await screen.findByRole('button', { name: 'Next occurrence' }));
    const selected = within(screen.getByRole('article'));
    expect(selected.getByText('No trace ID recorded.')).toBeInTheDocument();
    expect(selected.queryByRole('link', { name: 'Open trace →' })).not.toBeInTheDocument();
    expect(selected.getByText('No stacktrace recorded for this occurrence.')).toBeInTheDocument();
    expect(selected.getByText('Version').nextElementSibling).toHaveTextContent('Not recorded');
    expect(selected.getByRole('link', { name: 'Logs around this time →' })).toHaveAttribute('href', expect.stringContaining('service.name'));
    await user.click(selected.getByText('Recorded exception chain'));
    expect(selected.getByText('incomplete {chain')).toBeVisible();
    expect(selected.queryByText('worker-0')).not.toBeInTheDocument();
});

it('resets to the newest returned record after a refresh and handles an empty result', async () => {
    const user = userEvent.setup();
    function Refreshable() {
        const [items, setItems] = useState([record(0), record(1)]);
        return <><button onClick={() => setItems([record(5)])}>Refresh records</button><button onClick={() => setItems([])}>Clear records</button><ErrorOccurrences items={items} lookbackDays={30} sampled={false} /></>;
    }
    await renderAt(<Refreshable />);
    await user.click(await screen.findByRole('button', { name: 'Next occurrence' }));
    await user.click(screen.getByRole('button', { name: 'Refresh records' }));
    expect(screen.getByRole('heading', { name: 'Occurrence 1 of 1 loaded' })).toBeInTheDocument();
    expect(within(screen.getByRole('article')).getByText('worker-5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next occurrence' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous occurrence' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Clear records' }));
    expect(screen.queryByRole('region', { name: 'Exception occurrences' })).not.toBeInTheDocument();
});

it('reads causes in capture order with original frame indices and explicit omissions', async () => {
    const user = userEvent.setup();
    const item = record(0);
    const frame = { index: 0, file: 'app/Charge.php', line: 42, class: null, function: null, call_type: null, in_app: true };
    item.attributes = { 'exception.chain': JSON.stringify({ version: 1, exceptions: [
        { type: 'CheckoutFailed', message: 'Payment could not complete', code: 0, frames: [frame], frames_omitted: 0 },
        { type: 'ConnectException', message: 'DNS lookup failed', code: 'E_DNS', frames: [
            { ...frame, file: 'vendor/http/Transport.php', line: 91, in_app: false },
            { ...frame, index: 40, class: 'App\\PaymentGateway', function: 'charge', call_type: '->' },
        ], frames_omitted: 39 },
    ], truncated: true, fields_omitted: 2 }) };
    await renderAt(<ErrorOccurrences items={[item, record(1)]} lookbackDays={30} sampled={false} />);
    const chain = within(await screen.findByRole('region', { name: 'Exception chain' }));
    expect(chain.getAllByRole('heading').map(h => h.textContent)).toEqual(['Exception chain', 'CheckoutFailed', 'ConnectException']);
    expect(chain.getByText('Outer exception')).toBeVisible();
    expect(chain.getByText('Caused by')).toBeVisible();
    expect(chain.getByText('Code: 0')).toBeVisible();
    expect(chain.getByText('Code: E_DNS')).toBeVisible();
    expect(chain.getByText('Capture stopped before the end of the exception chain.')).toBeVisible();
    expect(chain.getByText('2 fields omitted during capture.')).toBeVisible();
    expect(chain.getByText('39 frames omitted during capture.')).toBeVisible();
    await user.click(chain.getByText('Show 2 recorded frames'));
    const frames = within(chain.getByRole('list', { name: 'ConnectException frames' }));
    expect(frames.getByText('#40')).toBeVisible();
    expect(frames.getByText('App\\PaymentGateway->charge()')).toBeVisible();
    expect(frames.getByText('vendor/http/Transport.php:91')).toBeVisible();
    expect(frames.queryByText('{main}')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next occurrence' }));
    expect(screen.queryByText('DNS lookup failed')).not.toBeInTheDocument();
    expect(screen.getByText('No frames recorded for this exception.')).toBeVisible();
});

it.each([
    'not json',
    '{"version":2,"exceptions":[]}',
    '{"version":1,"exceptions":[null],"truncated":false,"fields_omitted":0}',
])('keeps unreadable or unsupported chains available without hiding the legacy stack: %s', async (raw) => {
    const user = userEvent.setup();
    const item = record(0);
    item.attributes = { exception_chain: raw };
    await renderAt(<ErrorOccurrences items={[item]} lookbackDays={30} sampled={false} />);
    expect(await screen.findByText('Structured chain unavailable: unsupported or malformed capture.')).toBeVisible();
    expect(screen.getByText('send0()')).toBeVisible();
    await user.click(screen.getByText('Recorded exception chain'));
    expect(screen.getByText(raw.startsWith('{') ? /"version"/ : raw)).toBeVisible();
});

it('shows argument values and policy markers on their own frame and replaces them with the selected occurrence', async () => {
    const user = userEvent.setup();
    const item = record(0);
    const frame = { index: 1, file: 'app/Charge.php', line: 42, class: null, function: 'charge', call_type: null, in_app: true };
    item.attributes = { exception_chain: JSON.stringify({ version: 1, exceptions: [{
        type: 'ConnectionFailed', message: 'Could not connect', code: 0, frames_omitted: 0,
        frames: [{ ...frame, arguments_status: 'captured', arguments: [
            { name: 'url', value: 'https://payments.test/charge?token=[REDACTED]' },
            { name: 'password', value: '[REDACTED]' },
            { name: 'payload', value: '[omitted: not allowlisted]' },
            { name: 'options', value: { attempts: 0, retry: false, context: null, label: '', token: '[REDACTED:jwt]', stream: '[omitted: resource]' } },
            { name: 'custom', value: '<script>custom replacement</script>' },
            { name: 'futureReason', value: '[omitted: __proto__]' },
        ] }, { ...frame, index: 2, function: 'dispatch', arguments_status: 'unavailable', arguments: [] }],
    }], truncated: false, fields_omitted: 0 }) };
    const older = record(1);
    older.attributes = { exception_chain: JSON.stringify({ version: 1, exceptions: [{
        type: 'OlderFailure', message: 'Older call', code: 0, frames_omitted: 0,
        frames: [{ ...frame, arguments_status: 'captured', arguments: [] }],
    }], truncated: false, fields_omitted: 0 }) };
    await renderAt(<ErrorOccurrences items={[item, older]} lookbackDays={30} sampled={false} />);
    await user.click(await screen.findByText('Show 2 recorded frames'));
    const calls = within(screen.getByRole('list', { name: 'ConnectionFailed frames' })).getAllByRole('listitem');
    const captured = within(calls[0]!);
    expect(captured.getByText('$url')).toBeVisible();
    expect(captured.getByText('Partly redacted')).toBeVisible();
    expect(captured.getByText('"https://payments.test/charge?token=[REDACTED]"')).toBeVisible();
    expect(captured.getAllByText('Redacted')).toHaveLength(2);
    expect(captured.getByText('Parameter is not allowlisted.')).toBeVisible();
    expect(captured.getByText('Resource contents are not captured.')).toBeVisible();
    expect(captured.getByText('__proto__')).toBeVisible();
    for (const literal of ['0', 'false', 'null', '""', '"<script>custom replacement</script>"']) expect(captured.getByText(literal)).toBeVisible();
    expect(calls[0]!.querySelector('script')).toBeNull();
    expect(captured.queryByText('Not collected')).not.toBeInTheDocument();
    expect(within(calls[1]!).getByText('Not collected')).toBeVisible();
    expect(within(calls[1]!).getByText('PHP did not supply arguments.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Next occurrence' }));
    await user.click(screen.getByText('Show 1 recorded frame'));
    expect(screen.getByText('No arguments in the captured call.')).toBeVisible();
    expect(screen.queryByText('$url')).not.toBeInTheDocument();
    expect(screen.queryByText('Not collected')).not.toBeInTheDocument();
});

it.each([
    [undefined, undefined, 'No argument capture metadata on this frame.'],
    ['disabled', [], 'Argument capture was disabled.'],
    ['throw_site', [], 'Throw site has no call arguments.'],
    ['withheld', [], 'Capture or redaction failed; values withheld.'],
    ['unresolved', [{ name: 'known', value: 17 }], 'Parameter names could not be resolved safely.'],
    ['limited', [{ name: 'known', value: 17 }], 'Additional arguments exceeded the capture limit.'],
    ['captured', [{ value: 17 }], 'Argument data is missing or malformed.'],
    ['captured', null, 'Argument data is missing or malformed.'],
    ['future-status', [], 'Unrecognized argument capture status.'],
])('keeps the chain readable when argument capture is %s', async (status, args, reason) => {
    const user = userEvent.setup();
    const item = record(0);
    item.attributes = { exception_chain: JSON.stringify({ version: 1, exceptions: [{
        type: 'CallFailed', message: 'A failed call', code: 0, frames_omitted: 0,
        frames: [{ index: 7, file: 'app/Charge.php', line: 42, class: null, function: 'charge', call_type: null, in_app: true, arguments_status: status, arguments: args }],
    }], truncated: false, fields_omitted: 0 }) };
    await renderAt(<ErrorOccurrences items={[item]} lookbackDays={30} sampled={false} />);
    await user.click(await screen.findByText('Show 1 recorded frame'));
    expect(screen.getByText('charge()')).toBeVisible();
    expect(screen.getByText(reason)).toBeVisible();
    if (status === 'unresolved' || status === 'limited') expect(screen.getByText('17')).toBeVisible();
    expect(screen.queryByText('No arguments in the captured call.')).not.toBeInTheDocument();
    expect(screen.queryByText('Structured chain unavailable: unsupported or malformed capture.')).not.toBeInTheDocument();
});

it('distinguishes UI clipping from capture omissions and retains clipped data in the raw chain', async () => {
    const user = userEvent.setup();
    const item = record(0);
    item.attributes = { exception_chain: JSON.stringify({ version: 1, exceptions: [{
        type: 'CallFailed', message: 'A failed call', code: 0, frames_omitted: 0,
        frames: [{ index: 1, file: 'app/Charge.php', line: 42, class: null, function: 'charge', call_type: null, in_app: true,
            arguments_status: 'captured', arguments: Array.from({ length: 17 }, (_, i) => ({ name: `arg${i}`, value: `retained-value-${i}` })) }],
    }], truncated: false, fields_omitted: 0 }) };
    await renderAt(<ErrorOccurrences items={[item]} lookbackDays={30} sampled={false} />);
    await user.click(await screen.findByText('Show 1 recorded frame'));
    expect(screen.getByText('$arg15')).toBeVisible();
    expect(screen.queryByText('$arg16')).not.toBeInTheDocument();
    expect(screen.getByText('Not displayed')).toBeVisible();
    expect(screen.queryByText('Omitted')).not.toBeInTheDocument();
    await user.click(screen.getByText('Raw exception chain'));
    await user.click(screen.getByRole('button', { name: /Show all \d+ lines/ }));
    expect(screen.getByText(/"value": "retained-value-16"/)).toBeVisible();
});
