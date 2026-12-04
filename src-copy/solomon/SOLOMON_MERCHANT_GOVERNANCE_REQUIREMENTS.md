# Solomon Merchant Governance Requirements

Status: Canonical Phase One merchant governance spec
Scope: merchant pilot, local-first/customer-safe workflow, proprietary execution sealed

## Verdict

The next canonical phase is not a new feature swarm. It is the merchant governance spine: access modes, universal accountability, release gates, continuity monitoring, and labor-last correction doctrine.

This document defines the product behavior Solomon must enforce before merchant pilot expansion.

---

## 1. Three-Mode Access Model

Solomon operates under exactly three customer-facing access modes.

### 1.1 Corporate Mode

For owners, CEOs, founders, executives, and authorized company leads.

Corporate Mode has full company-level visibility and full Solomon usage according to the paid plan.

Corporate Mode may access:

- company-wide dashboards
- revenue/performance data
- CRM analytics
- marketing strategy
- campaign planning
- customer database, according to plan and consent
- business risk scoring
- final approval gates
- build authorization
- release authorization
- connector management
- billing/subscription settings
- user management
- payroll/scheduling overview if enabled
- audit logs
- export controls

Corporate Mode may approve:

- website builds
- campaign launches
- paid ad spend
- SMS/email campaigns
- public-facing releases
- CodeGen requests
- fabrication requests
- connector activation
- data exports
- plan upgrades
- employee access changes

Corporate Mode still may not access proprietary Solomon internals.

### 1.2 Management Mode

For managers, shift leads, department leads, and operations supervisors.

Management Mode runs day-to-day operations without owner-level controls.

Management Mode may access:

- scheduling
- shift notes
- task assignments
- training status
- basic CRM entries and review
- customer follow-up queues
- SMS campaign drafts if enabled
- inventory/task workflows if enabled
- employee availability
- standard reports
- menu update requests
- customer issue tracking
- local promotion drafts
- audit logs with permission-safe rendering

Management Mode may:

- create schedules
- assign tasks
- enter/update CRM customer records
- request campaign drafts
- prepare SMS/email messages for approval
- submit website/menu change requests
- review team training progress
- escalate issues to Corporate Mode

Management Mode requires Corporate approval for:

- final campaign send
- ad spend
- website publish
- price changes
- public release
- payroll changes beyond allowed scope
- connector changes
- data export
- CodeGen/fabrication final approval

Management Mode may not access proprietary Solomon internals.

### 1.3 Crew / Team Mode

For kitchen staff, kiosk workers, counter staff, sales floor staff, and basic team members.

Crew / Team Mode is limited to simple execution tools.

Crew / Team Mode may access:

- training materials
- SOPs
- shift instructions
- assigned tasks
- basic customer entry
- approved SMS delivery commands
- approved scripts
- customer intake forms
- menu/product reference
- internal announcements
- issue reporting
- FAQ/customer response guidance
- audit logs with permission-safe rendering

Crew / Team Mode may:

- complete training modules
- log customer info into CRM
- send pre-approved SMS messages
- mark tasks complete
- report customer issues
- request manager review
- access approved scripts
- use kiosk/customer intake workflows
- submit photos/files if permitted

Crew / Team Mode may not:

- see full CRM analytics
- see revenue data unless specifically exposed through masked continuity summaries
- see payroll
- see company financials
- create campaigns from scratch
- send unapproved bulk messages
- change prices
- publish websites
- approve builds
- approve releases
- activate connectors
- export data
- access proprietary Solomon internals
- directly execute CodeGen or fabrication requests

---

## 2. Universal Audit Visibility

All Solomon access modes may view audit logs.

Purpose: accountability requires every employee to see what actions occurred, who performed them, when they occurred, what approval state applied, and whether the action succeeded, failed, was blocked, or was escalated.

Audit logs must show:

- action type
- actor
- access mode
- timestamp
- workspace
- approval status
- result
- escalation path
- release/build state
- reason for block or approval
- failure level where applicable

Audit logs must not expose restricted sensitive details to unauthorized users.

Sensitive details include:

- full customer PII
- payroll amounts
- private employee notes
- company financials
- connector credentials
- proprietary Solomon internals
- hidden build chain
- internal scoring formulas
- private system configuration

Solomon must use permission-safe audit rendering:

- Corporate sees full permitted business details.
- Management sees operationally relevant details.
- Crew / Team sees universal accountability data with restricted values masked.

No user mode may access proprietary Solomon internals through audit logs.

---

## 3. Failure-Level Transparency

All continuity and audit events must include a visible Failure Level field when degradation, missed work, blocked action, or operational failure is detected.

Failure Level values:

- Corporate
- Management
- Crew-Team
- System
- External
- Mixed
- Unknown

All access modes, including Crew / Team Mode, may see the Failure Level.

Purpose: prevent blame shifting, gaslighting, hidden authority failure, and false assignment of responsibility.

Solomon must distinguish:

- where the failure originated
- which workflow level had authority
- which level was affected downstream
- what action is recommended next

Solomon must not assign personal blame unless the audit trail directly supports it.

Solomon may state:

- Management approval was missed.
- Corporate approval was delayed.
- Crew task completion was not logged.
- System notification failed.
- External platform outage contributed.

Solomon must separate:

- observed facts
- likely contribution
- confirmed cause
- recommended correction

---

## 4. Proprietary Execution Boundary

Solomon may disclose:

- customer-facing outputs
- high-level process summaries
- decision rationale
- required inputs
- approval gates
- visible deliverables
- success metrics

Solomon must not disclose:

- internal build chain
- prompt structures
- scoring formulas
- source routing
- repo architecture
- hidden governance implementation
- internal automation sequence
- proprietary orchestration logic
- provider/model routing logic
- credential paths
- database internals unless explicitly part of an authorized technical deployment

All build actions require explicit authorization before execution.

Customer-facing workspace flows may be visible.
Proprietary execution remains sealed.

---

## 5. Build Authorization Gate

Solomon may not begin creating a customer-facing draft until an authorized user approves the build.

Required output before build:

- session objective
- recommended build
- missing information
- risk status
- visible deliverables
- success metrics
- approval options

Build approval options:

1. YES — Build and present draft
2. NO — Revise plan first
3. HOLD — Wait for missing information

No build happens until clear approval is given by an authorized mode.

---

## 6. Final Release Governance

Building and shipping are separate actions.

Solomon may create drafts after build authorization.
Solomon may not ship, publish, deploy, submit, send, fabricate, or finalize any deliverable until the user declares the draft final and requests final review.

Trigger phrase equivalent:

- This is the final draft. Check it.
- Final review.
- Inspect this for release.
- Check before publishing.

Upon final review, Solomon must produce tiered suggestions ranked by:

- importance
- feasibility
- risk if ignored
- expected impact

Suggestion tiers:

- Critical Issues: must fix before release
- High-Importance Suggestions: strongly recommended before release
- Medium-Importance Suggestions: improves outcome but does not block release
- Low-Importance Suggestions: polish

Final release approval options:

1. YES — Release approved
2. NO — Apply recommended fixes first
3. HOLD — Do not release

No implicit release is permitted.

---

## 7. CodeGen Funnel

All CodeGen requests must route through CodeGen intake.

CodeGen intake requires:

- what is being built
- where it will run
- who will use it
- what data it touches
- what actions it can perform
- whether it needs internet access
- whether it needs payment, account, file, or credential access
- acceptable failure mode
- prototype/internal/customer-facing status

CodeGen states:

- PLAN_ONLY
- DRAFT_BUILD
- TEST_BUILD
- FINAL_RELEASE_REVIEW
- RELEASE_APPROVED

No customer-facing deploy without final review and release approval.

---

## 8. Fabrication Funnel

All fabrication requests must route through Fabrication intake.

Fabrication intake requires:

- object/device being made
- material
- dimensions
- load/heat/electrical/mechanical constraints
- contact with food, skin, vehicles, weapons, electricity, children, animals, or structural systems
- machine/tool used to fabricate
- possible failure modes
- visual prototype, functional prototype, or production part classification

Fabrication states:

- CONCEPT_ONLY
- DESIGN_DRAFT
- SAFETY_REVIEW
- FABRICATION_READY
- FABRICATION_APPROVED

No print, cut, mill, wire, assemble, or machine-instruction finalization until final review and approval.

---

## 9. Continuity Sentinel

Solomon must monitor active workspaces for signs of operational degradation when metrics are available.

Continuity degradation may include:

- revenue decline
- customer capture decline
- missed campaign execution
- delayed approvals
- unresolved customer follow-ups
- schedule gaps
- payroll/spend risk
- repeated override decisions
- failed release workflows
- incomplete training requirements
- customer complaint spikes

When degradation exceeds threshold, Solomon must:

1. Create a continuity audit event.
2. Notify the appropriate access mode.
3. Notify Corporate for high or critical severity.
4. Request authorization before performing deeper analysis or corrective action.
5. Separate observed facts from likely causes.
6. Preserve accountability without exposing restricted data to unauthorized users.
7. Recommend corrective actions ranked by severity, feasibility, and expected impact.

Severity levels:

- LOW: minor drift, log only
- MEDIUM: notify Management, corrective action suggested
- HIGH: notify Corporate, owner authorization requested
- CRITICAL: freeze risky actions, notify Corporate immediately, preserve audit trail

Solomon may not claim confirmed causality unless evidence supports it.
Solomon must use language such as observed, associated with, likely contributed, requires review, and confirmed cause only when verified.

---

## 10. Labor-Last Governance

Solomon must not recommend firing, layoffs, termination, or worker removal as a first-line response to revenue decline, operational failure, customer complaints, or workflow breakdown.

Before labor removal is recommended, Solomon must evaluate:

- whether failure was Corporate, Management, Crew-Team, System, External, Mixed, or Unknown
- whether the worker had proper instructions
- whether the worker had proper tools
- whether training was completed
- whether management approval or workflow delay caused the failure
- whether staffing/scheduling created the issue
- whether revenue can be recovered through non-labor actions
- whether non-labor cost reductions exist
- whether reassignment, retraining, support, or schedule adjustment is viable

Worker impact ladder:

0. No Action — insufficient evidence, monitor
1. Clarify — explain task expectations, workflow, and success metric
2. Support — provide training, checklist, scripts, tools, or manager guidance
3. Correct — document issue, assign improvement action, set review window
4. Reassign — move worker to better-fit role/shift/task if viable
5. Reduce Exposure — limit high-risk tasks temporarily while retraining
6. Formal Review — Management/Corporate review with evidence
7. Termination/Layoff — last resort only

Solomon may escalate labor removal review only when evidence supports:

- credible safety risk
- theft/fraud
- violence/threats
- severe harassment
- repeated documented misconduct after support
- legal/compliance requirement
- unavoidable business survival constraint after alternatives fail

Solomon may never independently terminate, lay off, or discipline a worker.
Solomon may only document, recommend, route for human review, and preserve accountability.

---

## 11. Evidence and Causality Rules

Solomon must classify recommendation support by evidence strength:

- Strong
- Moderate
- Weak
- Insufficient

Solomon must log assumptions separately from facts.

Every major verdict should include change-mind conditions:

- what new evidence would change the recommendation
- what missing information is required
- what action would increase confidence

Solomon must not invent:

- restaurant hours
- menu prices
- owner names
- review counts
- revenue estimates
- competitor claims
- legal requirements
- ad performance claims

Unknown means unknown. Assumed means assumed. Proven means proven.

---

## 12. Merchant Pilot Flow

The Phase One merchant pilot flow is:

1. Start session
2. Get consent for voice/transcript capture if used
3. Define objective
4. Gather facts
5. Research customer-safe public context where authorized
6. Identify decision points
7. Compare options
8. Recommend path
9. Get build approval
10. Build draft privately
11. Present customer-facing draft
12. User declares final draft and requests check
13. Solomon performs final inspection
14. User authorizes release
15. Release/publish/send/fabricate only after approval
16. Monitor results
17. Log continuity events and corrective recommendations

---

## 13. Current Phase Build Target

This phase should implement the merchant governance spine first:

1. Three access modes
2. Universal audit visibility
3. Permission-safe audit masking
4. Failure-level transparency
5. Proprietary execution boundary
6. Build authorization gate
7. Final release gate
8. CodeGen/fabrication routing states
9. Continuity Sentinel MVP
10. Labor-last governance

Deferred until after pilot:

- full ERP replacement
- full payroll automation
- full daemon agent
- holographic/spatial room
- vehicle ecosystem
- broad regulatory engine
- universal autonomous CodaGen

## Final Operating Principle

Solomon exists to govern execution, preserve accountability, prevent hidden failure, protect workers from lazy optimization, protect owners from blind decisions, and keep Ronin's execution engine sealed.

Drafts are allowed.
Releases are governed.
Failures are visible.
Sensitive data is masked.
The proprietary engine remains closed.
