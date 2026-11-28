interface Props {
    args: unknown;
    status: unknown;
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const omissions: Record<string, string> = {
    'not allowlisted': 'Parameter is not allowlisted.',
    'object': 'Object contents are not captured.',
    'resource': 'Resource contents are not captured.',
    'argument depth limit': 'Array depth limit reached.',
    'argument item limit': 'Array item limit reached.',
    'argument byte limit': 'Argument size limit reached.',
    'capture byte limit': 'Capture size limit reached.',
    'non-finite number': 'Non-finite number is not supported.',
};

function State({ label, reason }: { label: string; reason: string }) {
    return <span className="t-argument-state"><span className={`t-argument-badge ${label === 'Redacted' || label === 'Partly redacted' ? 'is-redacted' : label === 'Omitted' ? 'is-omitted' : ''}`}>{label}</span><span>{reason}</span></span>;
}

/** Only SDK markers carry a known meaning. Custom replacement text stays literal. */
function Value({ value, depth = 0 }: { value: unknown; depth?: number }) {
    if (typeof value === 'string') {
        if (/^\[REDACTED(?::[^\]]+)?\]$/.test(value)) return <State label="Redacted" reason="Value hidden by the capture or redaction policy." />;
        const omitted = /^\[omitted: ([^\]]+)\]$/.exec(value)?.[1];
        if (omitted) return <State label="Omitted" reason={Object.hasOwn(omissions, omitted) ? omissions[omitted]! : omitted} />;
        if (/\[REDACTED(?::[^\]]+)?\]/.test(value)) return <><State label="Partly redacted" reason="Only the retained text is shown." /><code className="t-argument-literal">{JSON.stringify(value)}</code></>;
    }
    if (value !== null && typeof value === 'object') {
        if (depth >= 4) return <State label="Not displayed" reason="Nested value exceeds the display limit; inspect the raw chain." />;
        const entries = Object.entries(value);
        if (entries.length === 0) return <code>{Array.isArray(value) ? '[]' : '{}'}</code>;
        return <><dl className="t-argument-values is-nested">{entries.slice(0, 32).map(([key, item]) => <div key={key}><dt><code>{key}</code></dt><dd><Value value={item} depth={depth + 1} /></dd></div>)}</dl>{entries.length > 32 && <State label="Not displayed" reason="More entries in the raw chain." />}</>;
    }
    return <code className="t-argument-literal">{JSON.stringify(value)}</code>;
}

/** Additive capture fields must never make an otherwise readable frame disappear. */
export function FrameArguments({ args, status }: Props) {
    let note;
    if (status === 'throw_site') note = <State label="Not applicable" reason="Throw site has no call arguments." />;
    else if (status === undefined || status === 'disabled' || status === 'unavailable') note = <State label="Not collected" reason={status === 'disabled' ? 'Argument capture was disabled.' : status === 'unavailable' ? 'PHP did not supply arguments.' : 'No argument capture metadata on this frame.'} />;
    else if (status === 'unresolved' || status === 'withheld') note = <State label="Omitted" reason={status === 'unresolved' ? 'Parameter names could not be resolved safely.' : 'Capture or redaction failed; values withheld.'} />;
    else if (status !== 'captured' && status !== 'limited') note = <State label="Not available" reason="Unrecognized argument capture status." />;

    const valid = Array.isArray(args) && args.every((arg): arg is { name: string; value: unknown } => object(arg) && typeof arg.name === 'string' && Object.hasOwn(arg, 'value'));
    // Unresolved capture may still contain the safely resolved prefix.
    const show = status === 'captured' || status === 'limited' || status === 'unresolved';
    return <div className="t-frame-arguments" aria-label="Frame arguments">
        <span className="t-argument-title">Arguments</span>
        {note}
        {show && !valid && <State label="Not available" reason="Argument data is missing or malformed." />}
        {show && valid && args.length > 0 && <dl className="t-argument-values">{args.slice(0, 16).map((arg, i) => <div key={i}><dt><code>${arg.name}</code></dt><dd><Value value={arg.value} /></dd></div>)}</dl>}
        {status === 'captured' && valid && args.length === 0 && <span className="t-dim">No arguments in the captured call.</span>}
        {status === 'limited' && <State label="Omitted" reason="Additional arguments exceeded the capture limit." />}
        {show && valid && args.length > 16 && <State label="Not displayed" reason="More arguments in the raw chain." />}
    </div>;
}
