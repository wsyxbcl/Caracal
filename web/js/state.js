// What the page has loaded. One shared object, so every module reads and
// replaces the same values.
export const state = {
    explorer: null,
    metadata: null,
    // The unfiltered explorer/metadata. `explorer` may be swapped to a
    // species-scoped one to reuse the time-analysis views for one species;
    // these keep the originals so we can restore.
    fullExplorer: null,
    fullMetadata: null,
    timeUnavailable: null,
    timePlaceholder: null,
    timeLazy: false, // does time analysis require a scope selection?
    timeExplorer: null, // the scoped explorer (built on demand)
};
