# ADR-0017: Knowledge inline image assets

## Status

Accepted for the architecture/content contract. Cloudinary is selected as the initial provider, conditional on verification of secure authenticated delivery in the target Free account. Implementation of upload/delivery remains blocked until that verification succeeds.

## Context

Knowledge bodies are stored as strings and rendered through the application-controlled subset in `src/lib/content/user-text.ts` and `src/components/content/user-text.tsx`. The shared `UserText` renderer is also used for Issue descriptions and intentionally does not render images, links, raw HTML or arbitrary URLs.

Issue #297 adds managed inline images to Knowledge only. Issue #290 (ADR-0016) makes the submitted Knowledge revision an immutable review snapshot. The exact body string, including stable asset references, must therefore be part of that immutable snapshot.

## Decision

### Provider

Use Cloudinary Image & Video API on its Free plan as the initial provider. Do not implement Cloudflare R2, dual-provider support, or a speculative storage abstraction. Keep application-facing identifiers provider-independent and keep Cloudinary credentials and signatures server-side.

Free plan currently includes 25 credits across storage, transformations and bandwidth. One credit corresponds to 1,000 transformations OR 1 GB storage OR 1 GB image bandwidth, and consumption is combined. Monitor rolling 30-day transformation/bandwidth usage and current storage. Reassess/upgrade before exceeding the included allowance or before usage creates unreliable delivery. Source: https://cloudinary.com/documentation/billing_and_plans

### Content syntax and persistence boundary

The Knowledge `body` remains a string. The supported image syntax is:

```markdown
![Descriptive alt text](asset:knowledge-image-id "Optional caption")
```

- `knowledge-image-id` is a stable, opaque, server-generated application asset ID, not a Cloudinary public ID or URL.
- Alt text is required and must be non-empty after trimming.
- Caption is optional.
- The article body stores only the opaque application asset reference. Provider IDs, delivery URLs, signatures and secrets are not stored in body text.
- A single submission snapshot captures the exact body string and its asset references. This must be coordinated with ADR-0016's immutable KnowledgeRevision snapshot.
- Asset ownership is bound to the author, stable Knowledge article, and working revision association. The backend is authoritative for these relationships.
- Only an asset referenced by the currently approved Knowledge revision may be publicly delivered.
- The shared `UserText` renderer stays unchanged. Knowledge gets a separate parser/renderer boundary, reusing safe inline-text primitives where appropriate, but it must not mutate or broaden Issue description rendering.

### Cloudinary security and delivery gate

Cloudinary's default `upload` delivery type is publicly accessible. Random public IDs are not access control.

The `private` delivery type protects the original but transformed derivatives can remain publicly accessible unless strict transformations are correctly configured. It is not sufficient by itself for unpublished content.

The `authenticated` delivery type protects both the original and derived assets and requires signed delivery URLs. Authenticated assets cannot use on-the-fly transformations; required derivatives must be generated eagerly and each signed derived URL returned/stored server-side.

Cloudinary's token-based and cookie-based access control features are documented as Advanced-plan-or-higher. They must not be assumed available on Free.

**Hard stop:** before implementing upload or image rendering, verify in the actual target Cloudinary Free account that `authenticated` delivery, signed delivery for eager derivatives, and required upload API parameters work on that account. The verification must demonstrate unauthenticated HTTP requests fail for both originals and derived assets, while a correctly signed delivery URL succeeds. Also verify that the capability does not require a paid add-on or plan upgrade. If any required capability is unavailable, stop and report the limitation. Do not use `upload`, public derivatives, guess-resistant public IDs, referrer restrictions or unverified settings as a workaround.

Application-level delivery endpoint may authorize every read against the current approved revision and proxy the image bytes, but it still cannot rely on a public underlying Cloudinary URL. This option must be evaluated in the proof if Cloudinary signed authenticated delivery is insufficient.

### Upload, validation and moderation lifecycle

1. The authenticated author requests an upload authorization scoped to an owned Knowledge article and current working revision.
2. The backend creates a server-generated asset ID and Cloudinary public ID. It issues only a short-lived signed upload authorization constrained to an image resource and the selected authenticated delivery type. The API secret is never sent to the browser.
3. The uploaded object remains inaccessible through an anonymous URL. Its initial application state is quarantined/unattached.
4. The backend confirms upload completion with Cloudinary server-side, then validates file signature/content rather than trusting MIME type or filename. Enforce JPEG/PNG/WebP only initially, with configurable byte-size, width, height and total-pixel limits. SVG is excluded. Reject malformed or decoder-failing images. Strip metadata that is not needed.
5. The application associates the asset with the author/article/working revision. Upload alone never changes article publication state.
6. Article submission captures references in the immutable revision. Reviewer workflow resolves the exact snapshot and its associated images.
7. Approval makes the new revision the published version. Only then may the application issue a short-lived signed delivery URL or authorize a delivery-proxy read for referenced assets.
8. Rejection leaves the prior published revision and image set unchanged. Rejected/pending/unattached assets never become anonymously accessible.
9. A bounded cleanup worker removes expired unattached or permanently rejected objects after checking references from working revisions, pending snapshots, published revisions, and any retained revision history. Cleanup is idempotent and never deletes a shared/referenced object.

### Rendering

The Knowledge-specific renderer emits only React elements and inert text. It resolves `asset:<id>` through an allowlisted application asset lookup, never by interpolating arbitrary user strings into a Cloudinary URL.

Images are responsive, preserve aspect ratio, provide dimensions when known to avoid layout shift, use lazy loading below the fold, and render an accessible fallback when unavailable. Captions render in `figcaption`; meaningful alt text is mandatory. No raw HTML, arbitrary remote URL, SVG, data URL or script-capable content is supported.

## Alternatives rejected

- Expanding shared `UserText`: rejected because it would change the Issue description rendering/security contract.
- Arbitrary external image URLs: rejected because they make delivery, availability, moderation and SSRF/security boundaries unmanageable.
- Cloudflare R2: not selected for this implementation; it would require separately owning the image transformation and delivery pipeline.
- Cloudinary `private` delivery alone: rejected because transformed derivatives may still be public.
- Cloudinary default `upload` delivery: rejected because originals and derivatives are publicly accessible.
- Public IDs as a security boundary: rejected; unguessability is not authorization.

## Consequences

- Knowledge and Issue rendering remain isolated.
- The provider remains replaceable at the application asset-ID boundary without implementing an abstraction now.
- Image delivery depends on a verified Cloudinary Free capability. If verification fails, implementation is blocked until the product decision changes.
- The Knowledge revision implementation must preserve asset associations and exact body references in immutable snapshots.

## Verification required before implementation

- Verify authenticated delivery type in the real Free account.
- Verify signed eager-derived image delivery and anonymous denial for original and all generated derivatives.
- Verify upload signing can constrain the browser upload to the required resource type/delivery type and cannot permit arbitrary upload options.
- Record reproducible HTTP evidence (status and response behavior) without committing credentials or signed URLs.
- If any security guarantee relies on an application delivery proxy, test that authorization happens against the current approved revision and that no Cloudinary public URL is exposed.

## References

- Issue #297: https://github.com/Mystify7777/aquaveda-v2/issues/297
- Issue #290 / ADR-0016: https://github.com/Mystify7777/aquaveda-v2/issues/290
- Shared content rendering boundary: `docs/architecture/user-content-rendering.md`
- Cloudinary plan/billing: https://cloudinary.com/documentation/billing_and_plans
- Cloudinary media access control: https://cloudinary.com/documentation/control_access_to_media
- Cloudinary upload parameters: https://cloudinary.com/documentation/upload_parameters

## Update: pre-implementation review (the hard stop is still in force)

**Status: the gate has not been passed and no implementation is authorized.** The reproducible procedure and tool for the owner to prove the five
conditions on the actual Free account are in `docs/architecture/knowledge-image-delivery-proof.md`. The findings below come from reviewing this ADR
against Cloudinary's documentation and this repository. They are **open decisions for the owner**, not changes to the ADR above.

1. **"Short-lived signed delivery URL" is not available on the Free plan (conflicts with the Upload and Approval steps).** A plain Cloudinary signed
   URL (`s--...--`) has no expiry; time-limited access is the token-based option, which is a separate paid capability, and Cloudinary itself notes that
   signing does not prevent link sharing. Consequences: (a) for an **approved** image a signed URL is effectively a permanent capability URL, which is
   acceptable because approval makes the image public by design; (b) for a **pending, rejected or unattached** image it is not acceptable to hand a
   permanent capability URL to a browser, so any author or reviewer preview of such an image must go through an **application delivery proxy** that
   authorizes each read (the ADR's own fallback), and no Cloudinary URL for those assets may ever be returned. Decision needed: proxy for
   unapproved assets only (signed URLs for approved ones), or proxy for everything.
2. **"Authenticated assets cannot use on-the-fly transformations" must be settled by evidence.** The proof script's informational check `I1` records
   whether a validly signed on-the-fly transformation is served. If it is, the ADR text should say that derivatives are generated eagerly **by design**
   (predictable cost and a closed set of sizes), not that anything else is impossible. Note that *eager generation* itself is evidenced only by the provider's
   report in the **upload response** (`C1b`): a successful signed delivery request cannot prove it, because that request may generate the derivative on demand.
3. **Readiness notes (not decisions).** (a) The reference syntax needs one pure parser used by the renderer (`src/lib/content/user-text.ts`, the
   existing Markdown-like subset) and by the backend (to derive the asset set for ownership and revision-snapshot validation); the repository's
   contract-boundary precedent (`src/lib/issues/discovery-contract.ts` re-exporting pure backend helpers) fits. (b) `KnowledgeRevision` (#307) is
   immutable, so the asset set belongs on the revision snapshot, derived from and validated against its body. (c) Asset records are a new persistence
   concept and need their own ADR (collection and lifecycle). (d) The body renderer on `main` is the plain subset from #88: ADR-0017 assumes the
   richer Markdown from #293, so that sequencing must be confirmed before any rendering work.
