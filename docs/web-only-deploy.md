# One-time web-only Pages candidate, v1.20.98

The user approved the website only. The main release workflow, native packages,
Android/Windows installers, GitHub releases, database and signing settings stay
unchanged. This branch is not for merge to main. It pins the exact approved
main commit and independently reviewed/pruned package and lock bytes; native
toolchains are genuinely absent from this isolated deployment graph, not
hidden from audit. Both full and runtime web-graph audits must pass. Exactly
three native-only Squirrel/glob, ASAR packing and cleanup fixture tests are
excluded by full name, while the mixed-file Pages fixture and all other units
still run. Targeted mock enrollment, the four mandatory isolated live QA cases
and already-running exact-main web/browser/schema evidence are required.
Nothing from QA or mock builds is promoted.

After the independent production job verifies target and artifact bytes,
the staging job calls the existing Pages script with PAGES_STAGE_ONLY=1.
It must observe the exact pinned old gh-pages head before and after staging,
verify the production and retained historical asset digests, and create
only qa/web-pages-stage-20261227 with a single parent equal to the old head.
It never pushes gh-pages. An owner-authorized compare-and-swap fast-forward
of gh-pages to that verified commit is separate (no force); verify the new
public entry bytes, marker and current assets before claiming deployment.
GitHub Actions GITHUB_TOKEN pushes alone do not trigger branch-based Pages.

The stage marker identifies the actual audited web build commit, not a
different main commit. A later full release must use a higher version
(v1.20.99 or later); existing same-version/different-source and older-version
promotion guards remain in force. No native release has been created.
