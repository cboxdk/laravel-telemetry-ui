import { useRef, useState } from 'react';
import type { ErrorGroupData } from '../../api/types';
import { Go } from '../../lib/links';
import { CodeBody } from '../panels/PanelBody';
import { ExceptionChain } from './ExceptionChain';

/** A bounded list of stored records, not an archive or a root-cause analysis. */
export function ErrorOccurrences({ items, lookbackDays, sampled }: {
    items: ErrorGroupData['occurrences']; lookbackDays: number; sampled: boolean;
}) {
    const [selection, setSelection] = useState({ items, index: 0 });
    const chooser = useRef<HTMLDetailsElement>(null);
    // A refreshed/scoped result is a new list. Never reuse a numeric offset
    // against it and silently show a different record as the selected one.
    const index = selection.items === items ? selection.index : 0;
    const occurrence = items[index];
    if (!occurrence) return null;

    const select = (next: number) => setSelection({ items, index: next });
    const d = occurrence.detail;
    const a = occurrence.attributes ?? {};
    const at = Math.floor(Number(occurrence.timestampNano ?? occurrence.nano) / 1e9);
    const chain = a.exception_chain || a['exception.chain'];
    const context = [
        ['Service', occurrence.service],
        ['Host', d.host],
        ['Environment', d.environment],
        ['Destination', a.url_full || a['url.full'] || a.http_url || a['http.url'] || a.server_address || a['server.address']],
        ['Method', a.http_request_method || a['http.request.method']],
        ['Version', a.service_version || a['service.version']],
        ['Deployment', a.deployment_id || a['deployment.id'] || d.release],
        ['Code', d.file ? `${d.file}${d.line ? `:${d.line}` : ''}` : ''],
    ];

    return (
        <section className="t-occurrences" aria-label="Exception occurrences">
            <div className="t-occurrence-nav">
                <h3 aria-live="polite">Occurrence {index + 1} <span className="t-dim">of {items.length} loaded</span></h3>
                <div className="t-row-gap">
                    <button type="button" className="t-btn t-btn-sm t-btn-secondary" aria-label="Previous occurrence" disabled={index === 0} onClick={() => select(index - 1)}>← Previous</button>
                    <button type="button" className="t-btn t-btn-sm t-btn-secondary" aria-label="Next occurrence" disabled={index === items.length - 1} onClick={() => select(index + 1)}>Next →</button>
                </div>
            </div>
            <p className="t-dim t-occurrence-note">Newest first · last {lookbackDays} days. {sampled ? 'The result limit was reached; older records may be missing.' : 'Only returned records are shown, not a complete history.'}</p>
            <details className="t-occurrence-chooser" ref={chooser}>
                <summary>Choose occurrence <span className="mono t-dim">{occurrence.at}</span></summary>
                <ol aria-label="Loaded occurrences">
                    {items.map((item, i) => (
                        <li key={i}><button type="button" aria-pressed={i === index} onClick={() => {
                            select(i);
                            if (chooser.current) {
                                chooser.current.open = false;
                                chooser.current.querySelector('summary')?.focus();
                            }
                        }}>
                            <span className="mono">{i + 1}. {item.at}</span>
                            <span>{item.detail.host || item.service || 'Unknown host'}</span>
                            <span className="t-dim">{item.message || item.detail.type}</span>
                        </button></li>
                    ))}
                </ol>
            </details>

            <article aria-label="Selected occurrence" className="t-occurrence-detail" key={`${index}-${occurrence.timestampNano ?? occurrence.nano}`}>
                <div>
                    <h4 className="mono">{d.type || 'Unknown exception'}</h4>
                    <p className="t-err-msg">{d.message || occurrence.message || 'No message recorded.'}</p>
                </div>
                <dl className="t-kv">{context.map(([label, value]) => (
                    <div className="t-kv-row" key={label}><dt>{label}</dt><dd className={value ? 'mono' : 't-dim'}>{value || 'Not recorded'}</dd></div>
                ))}</dl>
                <div className="t-row-gap t-occurrence-links">
                    {occurrence.traceId
                        ? <Go link={{ to: 'trace', id: occurrence.traceId, at: at * 1000 }} className="t-btn t-btn-sm t-btn-secondary">Open trace →</Go>
                        : <span className="t-dim">No trace ID recorded.</span>}
                    {!occurrence.frontend && <Go link={{ to: 'explore', signal: 'logs', where: occurrence.service ? [`service.name=${occurrence.service}`] : [], params: { from: String(at - 30), to: String(at + 30) } }} className="t-linkbtn">Logs around this time →</Go>}
                </div>
                {d.source && <section className="t-sect">
                    <h4 className="t-sect-title">Recorded source · {d.file}:{d.line}</h4>
                    <CodeBody data={{ text: d.source, language: 'php', highlight: d.source.split('\n').flatMap((line, i) => line.startsWith('> ') ? [i + 1] : []) }} />
                </section>}
                <ExceptionChain value={chain} stacktrace={d.stacktrace} />
                {Object.keys(a).length > 0 && <details className="t-occurrence-raw"><summary>All recorded attributes</summary><CodeBody data={{ text: JSON.stringify(a, null, 2), language: 'json' }} /></details>}
            </article>
        </section>
    );
}
