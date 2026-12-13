import type { RequestLogRecord } from "@projet/framework";

/** Compteurs en mémoire, propres à ce processus et remis à zéro à son redémarrage. */
export function createRequestMetrics() {
    const startedAt = performance.now();
    let requestsTotal = 0;
    let totalDurationMs = 0;
    const requestsByStatus: Record<string, number> = {};

    return {
        record(request: RequestLogRecord): void {
            requestsTotal += 1;
            totalDurationMs += request.durationMs;
            const status = String(request.status);
            requestsByStatus[status] = (requestsByStatus[status] ?? 0) + 1;
        },
        snapshot() {
            return {
                uptimeSeconds: (performance.now() - startedAt) / 1000,
                requestsTotal,
                averageDurationMs: requestsTotal === 0 ? 0 : totalDurationMs / requestsTotal,
                requestsByStatus: { ...requestsByStatus },
            };
        },
    };
}
