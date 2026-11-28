import { useMemo } from 'react';
import { CodeBody } from '../panels/PanelBody';
import { FrameArguments } from './FrameArguments';

interface CapturedFrame {
    index: number;
    file: string | null;
    line: number | null;
    class: string | null;
    function: string | null;
    call_type: string | null;
    in_app: boolean;
    arguments?: unknown;
    arguments_status?: unknown;
}

interface CapturedException {
    type: string;
    message: string;
    code: number | string;
    frames: CapturedFrame[];
    frames_omitted: number;
}

interface CapturedChain {
    version: 1;
    exceptions: CapturedException[];
    truncated: boolean;
    fields_omitted: number;
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string';

function isFrame(value: unknown): value is CapturedFrame {
    return object(value) && count(value.index) && nullableText(value.file)
        && (value.line === null || count(value.line)) && nullableText(value.class)
        && nullableText(value.function) && nullableText(value.call_type) && typeof value.in_app === 'boolean';
}

function isException(value: unknown): value is CapturedException {
    return object(value) && typeof value.type === 'string' && typeof value.message === 'string'
        && (typeof value.code === 'string' || (typeof value.code === 'number' && Number.isFinite(value.code)))
        && Array.isArray(value.frames) && value.frames.every(isFrame) && count(value.frames_omitted);
}

function isChain(value: unknown): value is CapturedChain {
    return object(value) && value.version === 1 && Array.isArray(value.exceptions)
        && value.exceptions.length > 0 && value.exceptions.every(isException)
        && typeof value.truncated === 'boolean' && count(value.fields_omitted);
}

/** Render the SDK's v1 capture without renumbering gaps or inferring a root cause. */
export function ExceptionChain({ value, stacktrace }: { value?: string; stacktrace: string }) {
    const parsed = useMemo((): unknown => {
        try { return JSON.parse(value ?? ''); } catch { return null; }
    }, [value]);
    const chain = isChain(parsed) ? parsed : null;

    return <>
        {chain ? <section className="t-exception-chain" aria-label="Exception chain">
            <h4 className="t-sect-title">Exception chain</h4>
            <p className="t-dim t-occurrence-note">{chain.exceptions.length} recorded · outermost first. Each cause has its own frames.</p>
            {chain.truncated && <p className="t-tone-warn">Capture stopped before the end of the exception chain.</p>}
            {chain.fields_omitted > 0 && <p className="t-tone-warn">{chain.fields_omitted} {chain.fields_omitted === 1 ? 'field' : 'fields'} omitted during capture.</p>}
            <ol className="t-exception-causes">
                {chain.exceptions.map((cause, i) => <li key={i}>
                    <div className="t-dim">{i === 0 ? 'Outer exception' : 'Caused by'}</div>
                    <h5 className="mono">{cause.type || 'Unknown exception'}</h5>
                    <p className="t-err-msg">{cause.message || 'No message recorded.'}</p>
                    <p className="t-dim mono">Code: {cause.code}</p>
                    {cause.frames_omitted > 0 && <p className="t-tone-warn">{cause.frames_omitted} {cause.frames_omitted === 1 ? 'frame' : 'frames'} omitted during capture.</p>}
                    {cause.frames.length > 0 ? <details className="t-occurrence-raw">
                        <summary>Show {cause.frames.length} recorded {cause.frames.length === 1 ? 'frame' : 'frames'}</summary>
                        <ol className="t-stack" aria-label={`${cause.type} frames`}>
                            {cause.frames.map((frame, j) => <li key={j} className={`t-stack-frame ${frame.in_app ? 'is-app' : 'is-vendor'}`}>
                                <span className="t-stack-n mono">#{frame.index}</span>
                                <span className="t-stack-call mono">{frame.function ? `${frame.class ?? ''}${frame.call_type ?? ''}${frame.function}()` : frame.index === 0 ? 'Throw site' : 'Call not recorded'}</span>
                                <span className="t-stack-file mono">{frame.file ? `${frame.file}${frame.line !== null ? `:${frame.line}` : ''}` : 'Source location not recorded'}</span>
                                <FrameArguments args={frame.arguments} status={frame.arguments_status} />
                            </li>)}
                        </ol>
                    </details> : <p className="t-dim">No frames recorded for this exception.</p>}
                </li>)}
            </ol>
        </section> : <section className="t-sect">
            <h4 className="t-sect-title">Stacktrace</h4>
            {value && <p className="t-tone-warn">Structured chain unavailable: unsupported or malformed capture.</p>}
            {stacktrace ? <CodeBody data={{ text: stacktrace, language: 'stacktrace' }} /> : <p className="t-dim">No stacktrace recorded for this occurrence.</p>}
        </section>}
        {value && <details className="t-occurrence-raw">
            <summary>{chain ? 'Raw exception chain' : 'Recorded exception chain'}</summary>
            <CodeBody data={{ text: parsed === null ? value : JSON.stringify(parsed, null, 2), language: 'json' }} />
        </details>}
        {chain && stacktrace && <details className="t-occurrence-raw">
            <summary>Recorded text stacktrace</summary>
            <CodeBody data={{ text: stacktrace, language: 'stacktrace' }} />
        </details>}
    </>;
}
