# Bubbles integration

`@hyperplexed/bubbles` is pinned to 0.8.1 (MIT, Hyperplexed), the version used in the approved elevation demo. npm retains its license; the lockfile pins the published integrity. `npm ci` applies the checked-in patch through `patch-package`.

The library owns stack ordering, spring trails, fling/docking, expanded selection, keyboard controls, reduced motion and magnetic dismissal. The consumer leaves committed dismissals to the library until removal; snapshot refreshes cannot reclaim them. Chiso supplies canonical Work content and its existing explicit watch store. There is one manager per app document.

The patch mounts library elements inside the app host's shadow root and uses that host's usable viewport. Positions and pointer coordinates remain in browser viewport coordinates. Composed event paths preserve inside/outside handling across custom controls. Assistive-technology click activation uses the existing keyboard activation path; physical taps retain pointer ownership. Reused panels refresh their accessible names with the bubble label. Retiring names clear before the exit fade. Focus return respects document focus; the consumer preserves logical focus across programmatic watch removal. Panel sizing reads the actual composer boundary through the existing library follow loop, respects the app's cap, and narrow rows reduce their gap. Modal contexts use the full usable viewport. No spring, friction, capture or gesture thresholds change.

On upgrade, review the patch against upstream, then verify real app motion, modal/focus behavior, safe areas, touch and native browser paint/input with the supported isolated stack. Do not replace the library with custom interaction code.
