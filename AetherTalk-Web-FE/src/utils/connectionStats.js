// Reads WebRTC stats to learn HOW a connection was established
// (direct host/srflx vs relayed through TURN). Foundation for the research phase.
export const getRouteInfo = async (peerConnection) => {
    if (!peerConnection?.getStats) return null;
    try {
        const stats = await peerConnection.getStats();
        const byId = {};
        stats.forEach(r => { byId[r.id] = r; });

        let pair = null;
        stats.forEach(r => {
            if (r.type === 'transport' && r.selectedCandidatePairId) pair = byId[r.selectedCandidatePairId];
        });
        if (!pair) {
            stats.forEach(r => {
                if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
            });
        }
        if (!pair) return null;

        const local = byId[pair.localCandidateId];
        const remote = byId[pair.remoteCandidateId];
        const localType = local?.candidateType;
        const remoteType = remote?.candidateType;
        const relayed = localType === 'relay' || remoteType === 'relay';
        return {
            route: relayed ? 'relay' : 'direct',
            localType,
            remoteType,
            protocol: local?.protocol,
            rttMs: pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
        };
    } catch {
        return null;
    }
};
