# Knowledge inline images: Cloudinary delivery proof (the #297 / ADR-0017 gate)

**Status: the gate has NOT been passed.** ADR-0017 forbids any upload or rendering implementation until the owner's actual Cloudinary **Free**
account proves the five conditions below. This page is the reproducible procedure and the tool for it. Nothing here is wired into the
application, adds a dependency or touches production code.

## What must be proven (from issue #297)

| # | Condition | Checks in the script |
| --- | --- | --- |
| 1 | The Free account accepts signed uploads with `type=authenticated` | `C1` (and `C0` records the plan) |
| 2 | Signed **eager derivatives** can be generated and delivered | `C1b` (the **upload response** reports the requested derivative as generated: transformation, width, bytes; this is the only proof of *eager* generation) and `C2b` (it is then delivered under signature, and is really the transformed image) |
| 3 | An anonymous request is denied for the original **and** every derived URL | `C3a` to `C3h` (unsigned, wrong signature, signature bound to the wrong path, `upload` and `private` type, unsigned on-the-fly) |
| 4 | A correctly signed request succeeds | `C2a`, `C2b` |
| 5 | None of this needs a paid add-on | `C0`, `C6` (gating calls succeeded on this plan; no plan-related error text) |

It also proves the upload authorization cannot be widened by the browser (`C4a` to `C4c`: changing `type`, changing `public_id` or adding an
unsigned parameter after signing is refused) and that the signed `allowed_formats` is enforced (`C5`: an SVG is refused).
`I1` is informational: it reports whether a validly **signed on-the-fly** transformation is served, which settles the ADR-0017 statement that
authenticated assets "cannot use on-the-fly transformations".

## How to run (once, by the account owner)

1. Use the **exact account** production would use (Free plan). Create no extra add-ons.
2. Copy `docs/architecture/knowledge-image-delivery-proof/cloudinary-free-proof.mjs` to a folder **outside the repository** (Node 20 or newer; it has no dependencies).
3. Run it with the account credentials in the environment (never commit them, never paste them into the issue):

```
CLOUDINARY_CLOUD_NAME=... CLOUDINARY_API_KEY=... CLOUDINARY_API_SECRET=... node cloudinary-free-proof.mjs > evidence.json
```

   Optional signing cross-check, to rule out a bug in the script as the reason a signed URL is refused:
   `npm i --no-save cloudinary` next to the script, then run with `CROSSCHECK_SDK=1` (condition `X1`).
4. The script uploads one generated 64 px PNG, probes the URLs, attempts three tampered uploads and one SVG upload (all must be refused) and
   **deletes everything it created** (`CLEANUP` in the output). Every upload attempt is recorded **before** it is sent and cleaned up under every delivery
   type (`authenticated`, `upload`, `private`) whatever the response said, so an unexpected-type, timed-out or odd-200 upload cannot leave an image behind. If a
   deletion cannot be proven, the verdict can never be `PASS` and the ids to delete by hand are printed (`MANUAL CLEANUP REQUIRED`). The output is redacted: no
   credentials, no signatures, no signed URLs.
5. Post `evidence.json` (it is safe to share) on #297. The exit code is `0` only for a full pass.

## How each HTTP outcome is classified

| Situation | Counts as |
| --- | --- |
| A request that must be **protected** returns 401, 403 or 404 | `PASS` (not served) |
| ... returns any 2xx | `FAIL` (served) |
| ... returns 5xx, 429, 408, 3xx, 400, or the request fails (network error, timeout) | `INCONCLUSIVE`: it proves nothing about protection |
| A **tampered upload** reaches signature validation and returns 401/403 with a signature error | `PASS` (the signed parameters were altered and the signature was rejected) |
| ... returns any 2xx | `FAIL` (accepted) |
| A tampered upload returns 400 for a missing timestamp or another pre-validation error | `INCONCLUSIVE` (the test did not reach signature validation) |
| A tampered upload returns anything else | `INCONCLUSIVE` |
| A request that must **succeed** (signed) fails with 5xx, 429, 408 or a network error | `INCONCLUSIVE` |
| ... is refused with 401/403/404, or served with the wrong content | `FAIL` (run the SDK cross-check to rule out a signing bug) |
| The upload is accepted but stored with a delivery type other than `authenticated` | `FAIL` (and the asset is deleted) |
| The upload response does not report the requested eager derivative as generated (missing, wrong size, a different transformation, an error) | `FAIL` for `C1b`, even if the transformed URL is later served: a signed request for it could have generated it **on demand**, so delivery alone proves nothing about eagerness |
| The upload is rejected only because our signature was refused | `INCONCLUSIVE` (a script/settings issue, not an entitlement result) |

The derivative is delivered under exactly the transformation spelling the provider **reported** (Cloudinary normalizes component order), so `C2b` tests the eager derivative and not a differently-spelled on-demand one. Denial probes run only **after** the asset was proven to exist by the signed probes; if that proof is missing the denial checks are skipped as `INCONCLUSIVE`.

## Reading the verdict

| Verdict | Meaning | Next step |
| --- | --- | --- |
| `PASS` | All gating conditions passed on this account. | Record it as an ADR-0017 update with the date and the script version; only then may implementation planning start. |
| `FAIL` | At least one gating condition failed (for example `C3*` means an asset was reachable without a valid signature). | **Stop.** Do not implement the Cloudinary design. Reopen ADR-0017 and evaluate its fallbacks (an application delivery proxy that never exposes an underlying public URL, or deferring images). |
| `INCONCLUSIVE` | A condition could not be evaluated (for example the usage endpoint refused the credentials). | Fix the cause and run again. Do not treat it as a pass. |

A `FAIL` on `C3*` or `C6` is a result about the account or plan, not a script problem, **unless** signed requests also fail (`C2*`): then run the SDK
cross-check first.

## Verified facts and known limits

- Cloudinary documents the `authenticated` delivery type as requiring a signed URL for both the original and derived assets. Time-limited access
  (token-based) and cookie-based access are separate, paid capabilities. A plain signed URL (`s--...--`) carries **no expiry**: see ADR-0017 update.
- The upload signature in the script (SHA-1 over the alphabetically sorted, `&`-joined parameters plus the secret) reproduces Cloudinary's documented
  example digest. If an account is configured for SHA-256 signatures, uploads will be refused with an invalid-signature error; that is a script
  setting, not an entitlement result.
- Cloudinary's CDN can take a moment to serve a fresh upload: signed "must succeed" probes retry; denial probes are made only **after** the asset has
  been proven to exist, so a 404 caused by propagation can never be mistaken for a denial.
- The proof is a point-in-time observation of one account. Re-run it if the plan, the account settings (for example strict transformations) or the
  delivery configuration change, and before relying on it for a production cutover.

## Self-test (reproducible from this repository)

`docs/architecture/knowledge-image-delivery-proof/mock-cloudinary.mjs` is an in-memory stand-in with deliberate misbehaviours, and `selftest.mjs` runs the
proof script against each of them:

```
node --test docs/architecture/knowledge-image-delivery-proof/selftest.mjs
```

Scenarios (21; each also asserts that **no test asset is left behind** and that no credential or real signature appears in any output): an enforcing server
(`PASS`), a server that serves unsigned URLs, a non-Free plan, denial probes answered with 500 / a dropped connection / a redirect / 400 (all `INCONCLUSIVE`,
never `PASS`), an upload stored under an unexpected type, a 200 with a non-JSON body, an upload that returns 500 but was created, an upload response that does not report the eager derivative / reports a wrong size / reports a different transformation (all `FAIL`), a harmless reordering of the reported components (`PASS`), an accepted tampered upload,
an accepted SVG, a signed URL that is refused or errors, and a cleanup that fails (verdict can never be `PASS`).

This validates the **script's logic only**. It says nothing about Cloudinary; only a run against the real account can.
