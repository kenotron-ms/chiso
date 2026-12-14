# Bubbles integration

`@hyperplexed/bubbles` is pinned to 0.8.1 (MIT, Hyperplexed), the version used in the approved elevation demo. npm retains its license; the lockfile pins the published integrity. `npm ci` applies the checked-in patch through `patch-package`.

The library owns stack ordering, spring trails, fling/docking, expanded selection, keyboard controls, reduced motion and magnetic dismissal. The consumer persists Watch removal at the library commit event, leaves exit motion to the library, and reconciles any later explicit Watch after removal; refreshes cannot reclaim a committed exit. Chiso supplies canonical Work content and its existing explicit watch store. There is one manager per app document.

The patch mounts library elements inside the app host's shadow root and uses that host's usable viewport. Positions and pointer coordinates remain in browser viewport coordinates. Composed event paths preserve inside/outside handling across custom controls. Assistive-technology click activation uses the existing keyboard activation path; physical taps retain pointer ownership. Reused panels refresh their accessible names with the bubble label. Retiring names clear before the exit fade. Focus return respects document focus; the consumer preserves logical focus across programmatic watch removal. Panel sizing reads the actual composer boundary through the existing library follow loop, respects the app's cap, and narrow rows reduce their gap. Modal contexts use the full usable viewport. Native paint margins include visible focus ink while native input retains the surface geometry. No spring, friction, capture or gesture thresholds change.

The native adapter includes the separate panel caret as paint-only geometry and follows the library's existing CSS hover transition for 200ms after style changes. Decorative caret and focus ink do not claim native input.

On upgrade, review the patch against upstream, then verify real app motion, modal/focus behavior, safe areas, touch and native browser paint/input with the supported isolated stack. Do not replace the library with custom interaction code.

# Sonner integration

`sonner-web-component` stays pinned to 0.1.4. Its patch keeps the library's motion,
thresholds and lifecycle while fixing pointer ownership, cancellation, accidental
clicks after movement, and interaction timer pausing. It also preserves explicitly
infinite durations during receipt updates. Outside releases clean up gesture/timer ownership; hidden cards are inert and a focused card stays visible in the one-card layout. `npm ci` applies the patch with
`patch-package`; upgrades must reconcile it against the new upstream source.
