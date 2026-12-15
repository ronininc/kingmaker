# One Studio runtime: build-source handoff

The installed Kingmaker/Launcher pair, private Studio ingress and board worker are one operational runtime. This source map identifies the build inputs and avoids treating a loopback fixture, a source merge or a static screenshot as evidence of the whole runtime.

| Part | Build source and output |
|---|---|
| Studio control and secure device enrollment | `studio/control/` in the Studio Operations source checkout; `KINGMAKER_STUDIO_CONTROL_INPUTS` plus the checked-in hash lock include only the five named modules, not their fixtures |
| Headscale ingress | `studio/headscale-ingress/` in the Studio Operations source checkout, built as the standalone Go ingress. Tenant profiles and keys remain outside both source trees. |
| Render entry points | `scripts/render-conductor.mjs`, `scripts/render-node.mjs`, and `lib/render-carriage.mjs`; included in the app payload as explicit commands, not auto-started |
| SSD-backed Open JEV | `native/jev-tensors/` and `lib/open-jev-working-set.mjs`; existing source is retained, but SSD adapter packaging and activation are deferred to a separate branch; not required for this release |
| CRM-independent board worker | `studio/agnostic-crm-container/`; separately built OCI image and explicit host board-job runner with a durable private receipt; no CRM credential, live write capability, or tenant identity in the image |
| Four-model video flow | The rebuilt queue and finishing tools are packaged, with explicit Blender/still-motion Mac previews. DGX stages remain off until the private toolchain is configured, and the first hardware test is after connection. |

Deploy these against the existing mesh and device routes. Do not automatically start a new ingress, modify a customer's CRM, add a new host port, or install a package from a partial worktree. Commit source and build instructions, not device keys, credentials, tenant records, models, generated films, or machine-local settings. Reuse the existing proof reports; the complete operational receipt must follow one actual device request through authorized Studio handoff, an actual worker and the requested output back to that device.
