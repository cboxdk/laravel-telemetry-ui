import { useState } from 'react';
import { useErrorGroup } from '../../api/hooks';
import type { Link as LinkData } from '../../api/types';
import { count } from '../../lib/format';
import { Go } from '../../lib/links';
import { ComposeIssue } from '../ComposeIssue';
import { CopyButton } from '../CopyButton';
import { Icon } from '../Icon';
import { Empty, ErrorState, Loading } from '../States';
import { ErrorOccurrences } from './ErrorOccurrences';

/**
 * Group summary and individual stored occurrences. Ticket drafts and the
 * Markdown snapshot describe the group, not the currently selected record.
 */
export function ErrorGroupView({ group, full = false }: { group: string; full?: boolean }) {
    const { data, error, isLoading } = useErrorGroup(group);
    const [composing, setComposing] = useState(false);

    if (isLoading) return <div className="t-pad"><Loading label="Reading this error's occurrences…" height={320} /></div>;
    if (error || !data) return <div className="t-pad"><ErrorState error={error} /></div>;

    const d = data.detail;
    const s = data.stats;
    // Every occurrence is an exception record in the logs: the same filter
    // powers "all events", "who", "which release" and "around this one".
    const occurrences = (extra: string[] = [], params: Record<string, string> = {}): LinkData => ({
        to: 'explore', signal: 'logs', where: [`exception_group=${group}`, ...extra], params: { period: `${data.lookbackDays}d`, ...params },
    });

    return (
        <div className="t-errgroup">
            <div className="t-dhead">
                <div className="t-dhead-top">
                    <span className="t-status t-status-danger">{s?.source ?? 'error'}</span>
                    <h2 className="mono">{d?.type ?? 'Unknown error'}</h2>
                </div>
                <div className="t-dhead-meta">
                    {!full && <Go link={{ to: 'page', page: 'error-detail', params: { group } }} className="t-btn t-btn-sm t-btn-secondary">Full issue page <Icon name="chevronRight" size={12} /></Go>}
                    {data.canCreateIssue && data.draft && <button type="button" className="t-btn t-btn-sm t-btn-secondary" onClick={() => setComposing(true)}><Icon name="plus" size={12} />Create issue{data.tracker ? ` in ${data.tracker}` : ''}</button>}
                    <CopyButton text={data.llm} label="Copy group as Markdown" />
                </div>
            </div>
            <div className="t-dbody">
                {s ? (
                    <div className="t-redrow">
                        <Go link={occurrences()} className="t-tile is-link" title="Every occurrence in Explore"><span className="k">Events<Icon name="chevronRight" size={11} /></span><span className="v">{count(s.count)}{s.sampled ? '+' : ''}</span></Go>
                        <Go link={occurrences([], { groupBy: 'user.id' })} className="t-tile is-link" title="Occurrences grouped by user"><span className="k">Users<Icon name="chevronRight" size={11} /></span><span className="v">{count(s.users)}</span></Go>
                        <div className="t-tile"><span className="k">First seen</span><span className="v t-small">{s.firstSeen}</span></div>
                        <div className="t-tile"><span className="k">Last seen</span><span className="v t-small">{s.lastSeen}</span></div>
                    </div>
                ) : <Empty>No occurrences in the last {data.lookbackDays} days.</Empty>}

                <ErrorOccurrences key={group} items={data.occurrences} lookbackDays={data.lookbackDays} sampled={s?.sampled ?? false} />

                {data.suspect && (
                    <div className="t-why">
                        <div className="t-why-title">Suspect: {data.suspect.kind} {data.suspect.label}</div>
                        <p>First seen {data.suspect.gap} after it ({data.suspect.time}).{data.suspect.notes ? ` ${data.suspect.notes}` : ''}</p>
                        {data.suspect.traceId && <Go link={{ to: 'trace', id: data.suspect.traceId }} className="t-linkbtn">deploy trace →</Go>}
                    </div>
                )}

                {data.releases.length > 0 && (
                    <section className="t-sect">
                        <h4 className="t-sect-title">Releases</h4>
                        <div className="t-chips">{data.releases.map((r) => r.release
                            ? <Go key={r.release} link={occurrences([`deployment.id=${r.release}`])} className="t-minchip mono is-link" title="Occurrences in this release"><span className="k">{r.release}</span>{r.count}</Go>
                            : <span key="none" className="t-minchip mono"><span className="k">—</span>{r.count}</span>)}</div>
                    </section>
                )}
            </div>
            {composing && data.draft && <ComposeIssue draft={data.draft} onClose={() => setComposing(false)} />}
        </div>
    );
}
